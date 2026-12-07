import type { FastifyInstance, FastifyReply } from 'fastify'
import { isDeepStrictEqual } from 'node:util'
import type pg from 'pg'
import {
  valueLossApplicationCreateSchema, valueLossApplicationParamsSchema,
  valueLossApplicationQuerySchema, valueLossApplicationsRoute, zodErrorToApiError,
  valueLossArchiveBrowseSchema, valueLossArchiveLinkSchema, valueLossArchivePageSchema, type CaseFileAgentConnection,
  trafficValueLossPartCatalogQuerySchema, valueLossCalculatorRequestSchema,
  valueLossCalculatorResponseSchema, valueLossCalculatorSavedResponseSchema,
  valueLossApplicationReportSchema, caseResearchReportResult,
  valueLossApplicationOutputSchema,
  valueLossApplicationUpdateSchema,
  valueLossApplicationCaseLinkSchema,
  valueLossApplicationMarketRequestSchema, valueLossApplicationMarketResponseSchema, valueLossMarketCandidatesSchema, peugeot208ActiveEtg5Profile,
  valueLossApplicationResearchSchema, valueLossApplicationResearchPackageSchema, valueLossApplicationEvidenceSummarySchema, valueLossApplicationWorkspaceSchema,
  valueLossApplicationDamageRecordSchema, valueLossApplicationAcceptanceSchema,
  valueLossArchiveScanSchema, valueLossArchivePdfPageSchema,
  valueLossApplicationDocumentTypesSchema, valueLossApplicationDocumentTypeUpdateSchema,
  valueLossArchiveInspectionSchema, valueLossArchiveInspectionResultSchema,
} from '@hasarbotu/contracts'
import { createAuthStore } from '../auth/store.js'
import { requireSession, sendForbidden } from '../auth/guard.js'
import { hasPermission } from '../auth/permissions.js'
import { failureBody } from '../errors/failure.js'
import { createValueLossApplicationStore } from './store.js'
import { valueLossPartCatalog } from '../traffic-value-loss/store.js'
import { calculateValueLoss } from '../traffic-value-loss/calculator.js'
import { discoverPublicMarket } from '../documents/market-discovery.js'
import { z } from 'zod'

export function registerValueLossApplicationRoutes(app: FastifyInstance, pool: pg.Pool, agent: CaseFileAgentConnection | undefined): void {
  const auth = createAuthStore(pool)
  const store = createValueLossApplicationStore(pool)
  const detailRoute = valueLossApplicationsRoute + '/:applicationId'
  app.get(detailRoute + '/workspace', async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    const requestId = String(request.id)
    if (!hasPermission(session.user, 'case_read')) return sendForbidden(reply, requestId)
    const params = valueLossApplicationParamsSchema.safeParse(request.params)
    if (!params.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(params.error, requestId) })
    const workspace = await store.loadWorkspace(session.user.organizationId, params.data.applicationId)
    if (!workspace) return reply.code(404).send(failureBody('not_found', 'Application not found.', requestId))
    return reply.header('Cache-Control', 'no-store').send(valueLossApplicationWorkspaceSchema.parse(workspace))
  })
  app.get(detailRoute + '/research', async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    const requestId = String(request.id)
    const params = valueLossApplicationParamsSchema.safeParse(request.params)
    if (!params.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(params.error, requestId) })
    const { applicationId } = params.data
    const { organizationId } = session.user
    if (!await store.read(organizationId, applicationId)) return reply.code(404).send(failureBody('not_found', 'Application not found.', requestId))
    return reply.header('cache-control', 'no-store').send({ package: await store.latestPackage(organizationId, applicationId) })
  })
  app.post(detailRoute + '/research', async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    const requestId = String(request.id)
    const params = valueLossApplicationParamsSchema.safeParse(request.params)
    const input = valueLossApplicationResearchSchema.safeParse(request.body)
    if (!params.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(params.error, requestId) })
    if (!input.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(input.error, requestId) })
    const { applicationId } = params.data
    const { binding, operation } = input.data
    if (['bind-damage', 'accept', 'listing-approval'].includes(operation.action) && !hasPermission(session.user, 'analysis_approve')) {
      return sendForbidden(reply, requestId)
    }
    if (operation.action !== 'verify' && !(operation.action === 'market-candidates' && !operation.items)
      && (!hasPermission(session.user, 'documents_write') || !hasPermission(session.user, 'folders_write'))) {
      return sendForbidden(reply, requestId)
    }
    const organizationId = session.user.organizationId
    if (agent?.organizationId !== organizationId) return reply.code(404).send(failureBody('not_found', 'Application research not found.', requestId))
    let costSource
    if (operation.action === 'accept') {
      if (!await store.read(organizationId, applicationId)) return reply.code(404).send(failureBody('not_found', 'Application not found.', requestId))
      const packed = await store.latestPackage(organizationId, applicationId)
      if (!operation.packageSha256 || packed?.researchStatus !== 'complete' || packed.sha256 !== operation.packageSha256) {
        return reply.code(409).send({ code: 'research_evidence_incomplete' })
      }
      const context = packed.context
      if (!operation.damageRecord || !operation.decision || !context || context.technicalPilot
        || context.binding.entryId !== binding.entryId || context.binding.reportSha256 !== binding.reportSha256
        || context.binding.vehicleIndex !== binding.vehicleIndex || context.damageRecord !== operation.damageRecord) {
        return reply.code(409).send({ code: 'research_binding_required' })
      }
      if (context.filedBy === session.user.id) return reply.code(409).send({ code: 'research_independent_approval_required' })
      if ('entryId' in operation.decision.costSource) {
        const { entryId, observationId } = operation.decision.costSource
        costSource = entryId === binding.entryId ? null : await store.reportSource(organizationId, applicationId, entryId, observationId)
        if (!costSource || !/\.pdf$/iu.test(costSource.path.at(-1) ?? '')) return reply.code(409).send({ code: 'research_cost_source_required' })
      }
    }
    const [source, workspaceId, verification] = await Promise.all([
      store.reportSource(organizationId, applicationId, binding.entryId),
      store.verifiedOutput(organizationId, applicationId),
      store.vehicleVerification(organizationId, applicationId, binding.entryId, binding.reportSha256, binding.vehicleIndex),
    ])
    if (operation.action === 'accept' && (!source || !workspaceId || caseResearchReportResult.safeParse(verification).data?.target !== 'operator_confirmed')) {
      return reply.code(409).send({ code: 'research_binding_required' })
    }
    if (!source || !workspaceId || !verification) return reply.code(404).send(failureBody('not_found', 'Application research context not found.', requestId))
    const savedResolution = await store.loadPowertrainResolution(organizationId, applicationId, binding)
    let resolution
    if (savedResolution) {
      const proof = caseResearchReportResult.shape.powertrainResolution.unwrap().parse(savedResolution.evidence)
      const secondSource = await store.reportSource(organizationId, applicationId, savedResolution.source_entry_id)
      if (!secondSource) return reply.code(409).send(failureBody('conflict', 'Powertrain evidence is unavailable.', requestId))
      const { sourceSha256, sourceKind, page, engine, fuel, type, reason, confirmed } = proof
      resolution = { source: secondSource, sourceSha256,
        input: { sourceEntryId: savedResolution.source_entry_id, sourceKind, page, engine, fuel, type, reason, confirmed } }
    }
    let result: unknown
    try {
      const response = await fetch(`http://127.0.0.1:${agent.port}/value-loss-output/research`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(110_000),
        headers: { authorization: `Bearer ${agent.secret}`, 'x-hb-office': organizationId, 'content-type': 'application/json' },
        body: JSON.stringify({ applicationId, workspaceId, owner: session.user.id, source, binding, operation, resolution, costSource }),
      })
      if ([404, 409, 422, 429, 503].includes(response.status)) {
        const error = z.object({ code: z.string().regex(/^[a-z_]{1,55}$/u) }).safeParse(await response.json())
        const status = operation.action === 'accept' && response.status === 404 ? 409 : response.status
        return reply.code(status).send({ code: error.success ? error.data.code : 'research_unavailable' })
      }
      if (response.ok) result = await response.json()
    } catch {
      // Report transport failures without identifying local documents.
    }
    if (!result) return reply.code(503).send(failureBody('service_unavailable', 'Application research unavailable.', requestId))
    if (operation.action === 'verify') return valueLossApplicationEvidenceSummarySchema.parse(result)
    if (operation.action === 'bind-damage') {
      const damage = valueLossApplicationDamageRecordSchema.parse(result)
      await store.recordDamageReview({ organizationId, actorUserId: session.user.id, requestId }, applicationId, binding, damage.name)
      return damage
    }
    if (operation.action === 'accept') {
      const approved = valueLossApplicationAcceptanceSchema.parse(result)
      if (approved.approvedBy !== session.user.id || approved.packageSha256 !== operation.packageSha256
        || approved.damageRecord !== operation.damageRecord || !isDeepStrictEqual(approved.binding, binding)
        || !isDeepStrictEqual(approved.decision, operation.decision)) {
        return reply.code(409).send({ code: 'research_acceptance_changed' })
      }
      const recorded = await store.recordAcceptance({ organizationId, actorUserId: session.user.id, requestId }, applicationId, approved)
      return recorded ?? reply.code(409).send({ code: 'research_acceptance_changed' })
    }
    if (operation.action === 'package') {
      const packed = valueLossApplicationResearchPackageSchema.parse(result)
      if (packed.acceptance !== 'pending' || packed.decision) {
        return reply.code(409).send({ code: 'research_acceptance_changed' })
      }
      return await store.recordPackage({ organizationId, actorUserId: session.user.id, requestId }, applicationId, packed)
    }
    if (operation.action === 'listing') return z.strictObject({ sha256: z.hash('sha256') }).parse(result)
    if (operation.action === 'market-candidates' || operation.action === 'listing-approval') return valueLossMarketCandidatesSchema.parse(result)
    return z.strictObject({ status: z.literal('verified'), amountKurus: z.number().int().positive(), source: z.url(), name: z.string() }).parse(result)
  })
  app.post(detailRoute + '/market-discovery', async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    const requestId = String(request.id)
    const params = valueLossApplicationParamsSchema.safeParse(request.params)
    const input = valueLossApplicationMarketRequestSchema.safeParse(request.body)
    if (!hasPermission(session.user, 'analysis_write')) return sendForbidden(reply, requestId)
    if (!params.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(params.error, requestId) })
    if (!input.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(input.error, requestId) })
    const { entryId, reportSha256, vehicleIndex } = input.data
    const organizationId = session.user.organizationId
    const { applicationId } = params.data
    if (agent?.organizationId !== organizationId) return reply.code(404).send(failureBody('not_found', 'Application research not found.', requestId))
    const saved = caseResearchReportResult.safeParse(await store.vehicleVerification(organizationId, applicationId, entryId, reportSha256, vehicleIndex))
    const source = await store.reportSource(organizationId, applicationId, entryId)
    if (!saved.success || !source) {
      return reply.code(404).send(failureBody('not_found', 'Vehicle verification not found.', requestId))
    }
    const { data: report } = saved
    const fields = new Map(report.fields.map(field => [field.key, field.value]))
    const brand = fields.get('brand')
    const modelYear = Number(fields.get('modelYear'))
    const mileage = fields.get('mileage')
    const peugeot = brand?.toLowerCase() === 'peugeot'
      ? peugeot208ActiveEtg5Profile(report.powertrainResolution?.type ?? fields.get('type')) : undefined
    const model = peugeot?.model ?? fields.get('model')
    if (report.totalLossPage || report.accidentDateConflict || (report.powertrainConflict?.length && !report.powertrainResolution)
      || !brand || !model || !/^\d{4}$/u.test(String(modelYear)) || modelYear < 1900 || modelYear > 2200) {
      return reply.code(409).send(failureBody('conflict', 'Vehicle research inputs require review.', requestId))
    }
    const freshness = await fetch('http://127.0.0.1:' + agent.port + '/value-loss-archive/verify', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(40_000),
      headers: { authorization: 'Bearer ' + agent.secret, 'x-hb-office': organizationId, 'content-type': 'application/json' },
      body: JSON.stringify({ ...source, sha256: reportSha256 }),
    }).catch(() => undefined)
    if (freshness?.status === 409) return reply.code(409).send(failureBody('conflict', 'Report source changed.', requestId))
    if (!freshness?.ok) return reply.code(503).send(failureBody('service_unavailable', 'Report source unavailable.', requestId))
    const result = await discoverPublicMarket({
      brand, model, modelYear,
      ...(peugeot ? { q: 'Active 1.2 PureTech ETG5', yakit: 'benzin', vites: 'otomatik', kasa: 'hatchback' } : {}),
      titleHints: [report.powertrainResolution?.engine ?? fields.get('engine') ?? peugeot?.engine,
        fields.get('trim') ?? peugeot?.trim, report.powertrainResolution?.fuel ?? fields.get('fuel') ?? peugeot?.fuel,
        fields.get('transmission') ?? peugeot?.transmission, fields.get('body') ?? peugeot?.body, fields.get('type')]
        .filter((value): value is string => Boolean(value)),
      ...(mileage && /^\d{1,8}$/u.test(mileage) && Number(mileage) <= 9_899_999 ? { mileageKm: Number(mileage) } : {}),
    }).catch(() => ({ items: [], blocked: false, unavailable: true }))
    if (result.unavailable) return reply.code(result.blocked ? 429 : 503).send(failureBody('service_unavailable', 'Market discovery unavailable.', requestId))
    return valueLossApplicationMarketResponseSchema.parse(result)
  })
  for (const method of ['GET', 'POST'] as const) {
    app.route({ method, url: detailRoute + '/case-links', handler: async (request, reply) => {
      const session = await requireSession(auth, request, reply)
      if (!session) return
      const requestId = String(request.id)
      const params = valueLossApplicationParamsSchema.safeParse(request.params)
      if (!params.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(params.error, requestId) })
      const { applicationId } = params.data
      const organizationId = session.user.organizationId
      if (!(await store.read(organizationId, applicationId))) return reply.code(404).send(failureBody('not_found', 'Application not found.', requestId))
      if (method === 'POST') {
        if (!hasPermission(session.user, 'case_write')) return sendForbidden(reply, requestId)
        const input = valueLossApplicationCaseLinkSchema.safeParse(request.body)
        if (!input.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(input.error, requestId) })
        if (!await store.linkCase({ organizationId, actorUserId: session.user.id, requestId }, applicationId, input.data.caseId)) {
          return reply.code(404).send(failureBody('not_found', 'Case not found.', requestId))
        }
      }
      return { cases: await store.listCases(organizationId, applicationId) }
    } })
  }
  app.get(detailRoute + '/history', async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    const requestId = String(request.id)
    const params = valueLossApplicationParamsSchema.safeParse(request.params)
    if (!params.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(params.error, requestId) })
    const organizationId = session.user.organizationId
    if (!(await store.read(organizationId, params.data.applicationId))) return reply.code(404).send(failureBody('not_found', 'Application not found.', requestId))
    return { events: await store.history(organizationId, params.data.applicationId) }
  })
  app.post(detailRoute + '/status', async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    const requestId = String(request.id)
    const params = valueLossApplicationParamsSchema.safeParse(request.params)
    const input = valueLossApplicationUpdateSchema.safeParse(request.body)
    if (!params.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(params.error, requestId) })
    if (!input.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(input.error, requestId) })
    const application = await store.updateStatus({
      organizationId: session.user.organizationId, actorUserId: session.user.id, requestId,
    }, params.data.applicationId, input.data.previousStatus, input.data.status)
    if (application === 'conflict') return reply.code(409).send(failureBody('conflict', 'Application status has changed.', requestId))
    return application ?? reply.code(404).send(failureBody('not_found', 'Application not found.', requestId))
  })
  app.post(valueLossApplicationsRoute + '/:applicationId/output', async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    const requestId = String(request.id)
    if (!hasPermission(session.user, 'folders_write')) return sendForbidden(reply, requestId)
    const params = valueLossApplicationParamsSchema.safeParse(request.params)
    if (!params.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(params.error, requestId) })
    const { applicationId } = params.data
    const organizationId = session.user.organizationId
    if (agent?.organizationId !== organizationId || !(await store.read(organizationId, applicationId))) {
      return reply.code(404).send(failureBody('not_found', 'Application output not found.', requestId))
    }
    const planned = await store.reserveOutput(organizationId, applicationId)
    let verified
    try {
      const response = await fetch(`http://127.0.0.1:${agent.port}/value-loss-output`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(110_000),
        headers: { authorization: `Bearer ${agent.secret}`, 'x-hb-office': organizationId, 'content-type': 'application/json' },
        body: JSON.stringify({ applicationId, workspaceId: planned.workspaceId }),
      })
      if (response.status === 404) return reply.code(404).send(failureBody('not_found', 'Application output configuration is unavailable.', requestId))
      if (response.status === 409) return reply.code(409).send(failureBody('conflict', 'Application output identity could not be verified.', requestId))
      if (response.ok) verified = valueLossApplicationOutputSchema.parse(await response.json())
    } catch {
      // Keep the reserved identity across disconnects.
    }
    if (!verified || verified.workspaceId !== planned.workspaceId || verified.relativePath !== planned.relativePath) {
      return reply.code(503).send(failureBody('service_unavailable', 'Application output could not be verified.', requestId))
    }
    await store.recordOutput({ organizationId, actorUserId: session.user.id, requestId }, applicationId, verified.workspaceId)
    return verified
  })
  app.post(valueLossApplicationsRoute + '/:applicationId/report', async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    const requestId = String(request.id)
    const params = valueLossApplicationParamsSchema.safeParse(request.params)
    const input = valueLossApplicationReportSchema.safeParse(request.body)
    if (!params.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(params.error, requestId) })
    if (!input.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(input.error, requestId) })
    const organizationId = session.user.organizationId
    const { applicationId } = params.data
    const { entryId, selection, resolution } = input.data
    const source = agent?.organizationId === organizationId ? await store.reportSource(organizationId, applicationId, entryId) : null
    if (!source || !agent) return reply.code(404).send(failureBody('not_found', 'Linked report not found.', requestId))
    let resolutionCommand
    if (resolution) {
      if (resolution.sourceEntryId === entryId) return reply.code(409).send(failureBody('conflict', 'A separate source is required.', requestId))
      const secondSource = await store.reportSource(organizationId, applicationId, resolution.sourceEntryId)
      if (!secondSource) return reply.code(404).send(failureBody('not_found', 'Linked resolution document not found.', requestId))
      resolutionCommand = { source: secondSource, input: resolution }
    }
    let report
    try {
      const response = await fetch(`http://127.0.0.1:${agent.port}/value-loss-archive/report`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(110_000),
        headers: { authorization: `Bearer ${agent.secret}`, 'x-hb-office': organizationId, 'content-type': 'application/json' },
        body: JSON.stringify({ ...source, selection, resolution: resolutionCommand }),
      })
      if (response.status === 409) return reply.code(409).send(failureBody('conflict', 'Report source or vehicle selection changed.', requestId))
      if (response.ok) report = caseResearchReportResult.parse(await response.json())
    } catch {
      // Return a bounded failure without disclosing source paths or credentials.
    }
    if (!report) return reply.code(503).send(failureBody('service_unavailable', 'Report review unavailable.', requestId))
    if (selection) {
      if (report.sha256 !== selection.reportSha256 || !report.vehicles[selection.vehicleIndex]?.selected
        || !['operator_confirmed', 'technical_pilot'].includes(report.target)) {
        return reply.code(409).send(failureBody('conflict', 'Report source or vehicle selection changed.', requestId))
      }
      await store.recordVehicleVerification({ organizationId, actorUserId: session.user.id, requestId }, applicationId, entryId, selection.vehicleIndex, report)
      const binding = { entryId, reportSha256: report.sha256, vehicleIndex: selection.vehicleIndex }
      if (resolution && report.powertrainResolution) {
        await store.recordPowertrainResolution({ organizationId, actorUserId: session.user.id, requestId },
          applicationId, binding, resolution.sourceEntryId, report.powertrainResolution)
      } else if (!resolution && report.powertrainConflict?.length) {
        const saved = await store.loadPowertrainResolution(organizationId, applicationId, binding)
        if (saved) report = { ...report, powertrainResolution: caseResearchReportResult.shape.powertrainResolution.parse(saved.evidence) }
      }
    }
    return report
  })
  const calculationRoute = valueLossApplicationsRoute + '/:applicationId/calculation'
  for (const operation of ['load', 'catalog', 'preview', 'save'] as const) {
    app.route({
      method: operation === 'load' || operation === 'catalog' ? 'GET' : 'POST',
      url: calculationRoute + (operation === 'catalog' || operation === 'preview' ? '/' + operation : ''),
      handler: async (request, reply) => {
        const session = await requireSession(auth, request, reply)
        if (!session) return
        const requestId = String(request.id)
        const params = valueLossApplicationParamsSchema.safeParse(request.params)
        if (!params.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(params.error, requestId) })
        const { applicationId } = params.data
        const organizationId = session.user.organizationId
        if (!(await store.read(organizationId, applicationId))) return reply.code(404).send(failureBody('not_found', 'Application not found.', requestId))
        if (operation === 'load') return valueLossCalculatorSavedResponseSchema.parse({ calculation: await store.loadCalculation(organizationId, applicationId) })
        if (operation === 'catalog') {
          const query = trafficValueLossPartCatalogQuerySchema.safeParse(request.query)
          if (!query.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(query.error, requestId) })
          return valueLossPartCatalog(query.data.vehicleGroupCode)
        }
        const input = valueLossCalculatorRequestSchema.safeParse(request.body)
        if (!input.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(input.error, requestId) })
        const result = valueLossCalculatorResponseSchema.parse(calculateValueLoss(input.data))
        if (operation === 'save' && result.amountMinor !== null && result.issues.length === 0) {
          await store.saveCalculation({ organizationId, actorUserId: session.user.id, requestId }, applicationId, input.data, result)
        }
        return result
      },
    })
  }
  app.get(valueLossApplicationsRoute + '/archive/roots', async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    return { roots: agent?.organizationId === session.user.organizationId ? await store.listRoots(session.user.organizationId) : [] }
  })
  async function browse(organizationId: string, root: string, path: string[], reply: FastifyReply, requestId: string) {
    if (agent?.organizationId !== organizationId || !(await store.listRoots(organizationId)).some(item => item.key === root)) {
      reply.code(404).send(failureBody('not_found', 'Archive root not found.', requestId))
      return
    }
    try {
      const response = await fetch(`http://127.0.0.1:${agent.port}/value-loss-archive`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { authorization: `Bearer ${agent.secret}`, 'x-hb-office': organizationId, 'content-type': 'application/json' },
        body: JSON.stringify({ root, path }),
      })
      if (response.status === 404) {
        reply.code(404).send(failureBody('not_found', 'Archive entry not found.', requestId))
        return
      }
      if (response.ok) return valueLossArchivePageSchema.parse(await response.json())
    } catch {
      // The response omits local paths, transport details and credentials.
    }
    reply.code(503).send(failureBody('service_unavailable', 'Archive preview unavailable.', requestId))
  }
  app.post(valueLossApplicationsRoute + '/archive/browse', async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    const input = valueLossArchiveBrowseSchema.safeParse(request.body)
    const requestId = String(request.id)
    if (!input.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(input.error, requestId) })
    return browse(session.user.organizationId, input.data.root, input.data.path, reply, requestId)
  })
  app.post(valueLossApplicationsRoute + '/archive/scan', async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    const requestId = String(request.id)
    const input = valueLossArchiveBrowseSchema.safeParse(request.body)
    if (!input.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(input.error, requestId) })
    if (input.data.path.length) return reply.code(400).send(failureBody('validation_error', 'Root scan requires an empty path.', requestId))
    const organizationId = session.user.organizationId
    if (agent?.organizationId !== organizationId || !(await store.listRoots(organizationId)).some(item => item.key === input.data.root)) {
      return reply.code(404).send(failureBody('not_found', 'Archive root not found.', requestId))
    }
    try {
      const response = await fetch(`http://127.0.0.1:${agent.port}/value-loss-archive/scan`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
        headers: { authorization: `Bearer ${agent.secret}`, 'x-hb-office': organizationId, 'content-type': 'application/json' },
        body: JSON.stringify(input.data),
      })
      if (response.ok) return valueLossArchiveScanSchema.parse(await response.json())
    } catch {
      // Local paths and transport credentials stay inside the File Agent.
    }
    return reply.code(503).send(failureBody('service_unavailable', 'Archive scan unavailable.', requestId))
  })
  app.post(valueLossApplicationsRoute + '/archive/inspect', async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    const requestId = String(request.id)
    const input = valueLossArchiveInspectionSchema.safeParse(request.body)
    if (!input.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(input.error, requestId) })
    const organizationId = session.user.organizationId
    if (agent?.organizationId !== organizationId || !(await store.listRoots(organizationId)).some(item => item.key === input.data.root)) {
      return reply.code(404).send(failureBody('not_found', 'Archive root not found.', requestId))
    }
    try {
      const response = await fetch(`http://127.0.0.1:${agent.port}/value-loss-archive/inspect`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(110_000),
        headers: { authorization: `Bearer ${agent.secret}`, 'x-hb-office': organizationId, 'content-type': 'application/json' },
        body: JSON.stringify(input.data),
      })
      if (response.status === 409) return reply.code(409).send(failureBody('conflict', 'Archive document has changed.', requestId))
      if (response.ok) return valueLossArchiveInspectionResultSchema.parse(await response.json())
    } catch {
      // Local documents are processed only by the File Agent.
    }
    return reply.code(503).send(failureBody('service_unavailable', 'Archive document inspection unavailable.', requestId))
  })
  for (const method of ['GET', 'POST'] as const) {
    app.route({ method, url: detailRoute + '/document-types', handler: async (request, reply) => {
      const session = await requireSession(auth, request, reply)
      if (!session) return
      const requestId = String(request.id)
      const params = valueLossApplicationParamsSchema.safeParse(request.params)
      if (!params.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(params.error, requestId) })
      const { applicationId } = params.data
      const organizationId = session.user.organizationId
      if (!(await store.read(organizationId, applicationId))) return reply.code(404).send(failureBody('not_found', 'Application not found.', requestId))
      if (method === 'POST') {
        const input = valueLossApplicationDocumentTypeUpdateSchema.safeParse(request.body)
        if (!input.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(input.error, requestId) })
        const result = await store.updateDocumentType({ organizationId, actorUserId: session.user.id, requestId }, applicationId, input.data)
        if (result === 'missing') return reply.code(404).send(failureBody('not_found', 'Linked document not found.', requestId))
        if (result === 'conflict') return reply.code(409).send(failureBody('conflict', 'Document classification or source changed.', requestId))
      }
      return valueLossApplicationDocumentTypesSchema.parse({ documents: await store.listDocumentTypes(organizationId, applicationId) })
    } })
  }
  app.get(detailRoute + '/sources/:entryId/pdf', async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    const requestId = String(request.id)
    const params = valueLossApplicationParamsSchema.extend({ entryId: z.uuid() }).safeParse(request.params)
    const page = z.coerce.number().int().min(1).max(10000).default(1)
    const query = z.union([
      z.strictObject({ page, observationId: z.uuid() }),
      z.strictObject({ page, sha256: z.hash('sha256') }),
    ]).safeParse(request.query)
    if (!params.success || !query.success) return reply.code(400).send(failureBody('validation_error', 'Invalid PDF preview request.', requestId))
    const organizationId = session.user.organizationId
    const observationId = 'observationId' in query.data ? query.data.observationId : undefined
    const { applicationId, entryId } = params.data
    const source = agent?.organizationId === organizationId ? await store.reportSource(organizationId, applicationId, entryId, observationId) : null
    if (!source && observationId && agent?.organizationId === organizationId && await store.reportSource(organizationId, applicationId, entryId)) {
      return reply.code(409).send(failureBody('conflict', 'Archive document has changed.', requestId))
    }
    if (!source || !agent || !/\.pdf$/iu.test(source.path.at(-1) ?? '')) {
      return reply.code(404).send(failureBody('not_found', 'Linked PDF not found.', requestId))
    }
    const disconnected = new AbortController()
    const cancel = () => disconnected.abort()
    reply.raw.once('close', cancel)
    try {
      const response = await fetch(`http://127.0.0.1:${agent.port}/value-loss-archive/pdf`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.any([disconnected.signal, AbortSignal.timeout(50_000)]),
        headers: { authorization: `Bearer ${agent.secret}`, 'x-hb-office': organizationId, 'content-type': 'application/json' },
        body: JSON.stringify({ ...source, page: query.data.page, ...('sha256' in query.data ? { sha256: query.data.sha256 } : {}) }),
      })
      if (response.status === 409) return reply.code(409).send(failureBody('conflict', 'Archive document has changed.', requestId))
      if (response.status === 404) return reply.code(404).send(failureBody('not_found', 'Archive PDF unavailable.', requestId))
      if (response.status === 429) return reply.code(429).send(failureBody('service_unavailable', 'PDF preview capacity reached.', requestId))
      if (response.ok) return reply.header('cache-control', 'no-store').send(valueLossArchivePdfPageSchema.parse(await response.json()))
    } catch {
      // Keep storage details and original PDF bytes on the File Agent.
    } finally { reply.raw.off('close', cancel) }
    if (disconnected.signal.aborted) return
    return reply.code(503).send(failureBody('service_unavailable', 'PDF preview unavailable.', requestId))
  })
  const sourceRoute = valueLossApplicationsRoute + '/:applicationId/sources'
  for (const method of ['GET', 'POST'] as const) {
    app.route({ method, url: sourceRoute, handler: async (request, reply) => {
      const session = await requireSession(auth, request, reply)
      if (!session) return
      const requestId = String(request.id)
      const params = valueLossApplicationParamsSchema.safeParse(request.params)
      if (!params.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(params.error, requestId) })
      const { applicationId } = params.data
      const organizationId = session.user.organizationId
      if (!(await store.read(organizationId, applicationId))) return reply.code(404).send(failureBody('not_found', 'Application not found.', requestId))
      if (method === 'POST') {
        const input = valueLossArchiveLinkSchema.safeParse(request.body)
        if (!input.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(input.error, requestId) })
        const { root, path, kind, modifiedAt, size } = input.data
        const name = path.at(-1)
        if (!name && kind === 'document') return reply.code(400).send(failureBody('validation_error', 'Document path is required.', requestId))
        const observation = await store.sourceObservation(organizationId, applicationId, root, path.join('/'), kind)
        const page = await browse(organizationId, root, path.slice(0, -1), reply, requestId)
        if (!page) return
        const selected = page.entries.find(entry => entry.name === name && entry.kind === kind)
        if (name && (!selected || selected.modifiedAt !== modifiedAt || (selected.size ?? undefined) !== size)) {
          return reply.code(409).send(failureBody('conflict', 'Archive entry has changed. Preview it again.', requestId))
        }
        const linked = await store.linkSource({ organizationId, actorUserId: session.user.id, requestId }, applicationId, {
          root, path: name ? [...page.path, name].join('/') : '', kind,
          modifiedAt: selected?.modifiedAt ?? null, size: selected?.size ?? null,
        }, undefined, observation)
        if (!linked) return reply.code(409).send(failureBody('conflict', 'Archive link changed. Preview it again.', requestId))
      }
      return { sources: await store.listSources(organizationId, applicationId) }
    } })
  }
  app.get(valueLossApplicationsRoute, async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    const query = valueLossApplicationQuerySchema.safeParse(request.query)
    if (!query.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(query.error, String(request.id)) })
    return store.list(session.user.organizationId, query.data)
  })
  app.get(valueLossApplicationsRoute + '/:applicationId', async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    const params = valueLossApplicationParamsSchema.safeParse(request.params)
    const requestId = String(request.id)
    if (!params.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(params.error, requestId) })
    const application = await store.read(session.user.organizationId, params.data.applicationId)
    return application ?? reply.code(404).send(failureBody('not_found', 'Application not found.', requestId))
  })
  app.post(valueLossApplicationsRoute, async (request, reply) => {
    const session = await requireSession(auth, request, reply)
    if (!session) return
    const input = valueLossApplicationCreateSchema.safeParse(request.body)
    const requestId = String(request.id)
    if (!input.success) return reply.code(400).send({ ok: false, error: zodErrorToApiError(input.error, requestId) })
    const organizationId = session.user.organizationId
    let folder: Parameters<typeof store.create>[2]
    if (input.data.folder) {
      const replay = await store.previousCreate(organizationId, session.user.id, input.data)
      if (replay !== undefined) return replay ?? reply.code(409).send(failureBody('conflict', 'Request key was used with different data.', requestId))
      const { root, path, modifiedAt } = input.data.folder
      const name = path.at(-1)
      const page = await browse(organizationId, root, path.slice(0, -1), reply, requestId)
      if (!page) return
      const entry = page.entries.find(candidate => candidate.name === name && candidate.kind === 'folder')
      if (name && (!entry || entry.modifiedAt !== modifiedAt)) {
        return reply.code(409).send(failureBody('conflict', 'Archive folder has changed. Preview it again.', requestId))
      }
      folder = { root, path: name ? [...page.path, name].join('/') : '', kind: 'folder', modifiedAt: entry?.modifiedAt ?? null, size: null }
    }
    const application = await store.create({ organizationId, actorUserId: session.user.id, requestId }, input.data, folder)
    return application ?? reply.code(409).send(failureBody('conflict', 'Request key was used with different data.', requestId))
  })
}
