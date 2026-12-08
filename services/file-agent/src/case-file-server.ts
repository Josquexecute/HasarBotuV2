import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'
import { pipeline } from 'node:stream/promises'
import { previewPdfBytes } from './case-file-preview.js'
import { valueLossArchivePdfPreviewCommandSchema, caseFileAgentCommand, caseFileChunkBytes, caseResearchEvidenceResult, caseResearchPowertrainResolution, caseResearchReportResult, valueLossArchiveBrowseSchema, valueLossArchiveReportCommandSchema, type CaseResearchReportResult, type CaseFileAgentConnection, type CaseFileLocation } from '@hasarbotu/contracts'
import { CaseFilesError, createCaseFileOperations } from './case-files.js'
import { parseManualListingUrl } from '@hasarbotu/contracts'
import { applicationMarket } from './value-loss-research/application-market.js'
import { assessMarketSuitability } from './value-loss-research/market.js'
import type { AgentConfig } from './config.js'
import { checkCaseFreshness } from './freshness-gate-client.js'
import { matchesCaseFolder } from './folder-identity.js'
import type { extractExpertReport } from './value-loss-research/report-pdf.js'
import { runValueLossResearch } from './value-loss-research/index.js'
import { inspectArchiveDocument } from './value-loss-research/document-inspection.js'
import { readCaseResearchEvidence } from './value-loss-research/case-evidence.js'
import { buildCaseResearchZip, researchDigest } from './value-loss-research/case-package.js'
import { createResearchPublisher } from './value-loss-research/case-publication.js'
import { saveResearchListing, saveResearchTsb } from './value-loss-research/capture.js'
import { bindingRecordName, findDamageReviewSource, matchesBindingRecord, requireApplicationAcceptancePackage, researchCaseAcceptance } from './value-loss-research/case-acceptance.js'
import { browseValueLossArchive, isStableArchivePath, nativeStoragePath, ordinaryStorageRoot, readValueLossArchivePdf, scanValueLossArchive } from './value-loss-archive.js'
import { valueLossApplicationOutputCommandSchema, valueLossApplicationResearchCommandSchema, valueLossApplicationResearchPackageSchema, valueLossApplicationEvidenceSummarySchema, valueLossApplicationDamageRecordSchema, valueLossApplicationAcceptanceSchema } from '@hasarbotu/contracts'
import { valueLossArchiveInspectionResultSchema } from '@hasarbotu/contracts'
import { provisionCaseWorkspace } from './workspace-provisioner.js'
import { isUnderRoot } from './path-resolver.js'

const maxCommandBytes = 1024 * 1024
const canonicalResearchText = (value: string) =>
  value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleUpperCase('tr-TR')

function vehicleSources(vehicle: Awaited<ReturnType<typeof extractExpertReport>>['vehicles'][number]) {
  const identity = ['plate', 'vin', 'brand', 'type', 'model'] as const
  return [...new Set(identity.flatMap(key => (vehicle.fields[key] ?? [])
    .filter(item => item.valid).map(item => item.source)))]
}

type ParsedReport = Awaited<ReturnType<typeof extractExpertReport>>
function reportVehicleDetails(result: ParsedReport, index: number | undefined) {
  const selected = result.vehicles[index ?? -1]
  const fields = selected?.fields
  const conflict = selected?.powertrainConflict ? [...(fields?.engine ?? []), ...(fields?.fuel ?? [])]
    .map(({ value, source }) => ({ value: value.slice(0, 160), text: source.text.slice(0, 500), page: source.page, box: [...source.box] as [number, number, number, number] })) : undefined
  const confirmed = (['brand', 'type', 'trim', 'modelYear', 'mileage', 'model', 'engine', 'fuel', 'transmission', 'body', 'plate', 'registrationDate', 'usage', 'marketValue', 'faultCandidate'] as const).flatMap(key => {
    if (conflict && (key === 'fuel' || key === 'engine')) return []
    const values = fields?.[key] ?? []
    const first = values[0]
    return first && first.value.length <= 160 && values.every(item => item.valid && item.value === first.value)
      ? [{ key, value: first.value, page: first.source.page }] : []
  })
  return {
    sha256: result.sha256, accidentDate: result.accidentDate.value ?? null, accidentDateConflict: result.accidentDate.status === 'conflict',
    vehicles: result.vehicles.map((vehicle, candidate) => ({
      role: vehicle.role, page: vehicle.heading.page, selected: candidate === index,
      description: (['brand', 'type', 'plate', 'modelYear'] as const).flatMap(key =>
        (vehicle.fields[key] ?? []).filter(field => field.valid).map(field => field.value)).join(' / ').slice(0, 320),
    })),
    ...(conflict ? { powertrainConflict: conflict } : {}),
    ...(result.totalLossEvidence[0] ? { totalLossPage: result.totalLossEvidence[0].page } : {}),
    fields: confirmed, pendingRegions: result.regions.length,
  } satisfies Omit<CaseResearchReportResult, 'target'>
}

function localOcrAssets() {
  const assets = dirname(createRequire(import.meta.url).resolve('@tesseract.js-data/tur'))
  return join(assets, '4.0.0_best_int')
}

async function body(request: IncomingMessage, limit: number) {
  const chunks: Buffer[] = []
  let size = 0
  const declared = Number(request.headers['content-length'])
  if (!Number.isSafeInteger(declared) || declared < 0 || declared > limit) throw new CaseFilesError(413, 'invalid_length')
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) throw new CaseFilesError(413, 'invalid_length')
    chunks.push(chunk)
  }
  if (size !== declared) throw new CaseFilesError(400, 'invalid_length')
  return Buffer.concat(chunks, size)
}

function json(reply: ServerResponse, status: number, result: object) {
  reply.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  reply.end(JSON.stringify(result))
}

export async function startCaseFileServer(config: AgentConfig, connection: CaseFileAgentConnection, options: { technicalPilot?: boolean; pilotApplicationOutputRoot?: string } = {}) {
  if (!config.freshnessGate) throw new Error('The case file server requires the File Agent freshness gate')
  const stage = await mkdtemp(join(tmpdir(), 'hb-case-files-'))
  const operations = createCaseFileOperations(config.roots, stage, async (root, path, destination) =>
    (await checkCaseFreshness(config.freshnessGate, root, path, destination ? { operation: 'file_destination' } : {})).ready,
  (root, location) => matchesCaseFolder(root, location.folder, location.folderIdentity, config.freshnessGate))
  const outputBinding = options.technicalPilot ? undefined : config.valueLossOutputBinding
  const outputRoot = options.technicalPilot ? options.pilotApplicationOutputRoot : outputBinding?.physicalRoot
  async function outputFresh(root: string, path: string, operation?: 'workspace' | 'file_destination', workspaceId?: string) {
    return (await checkCaseFreshness(config.freshnessGate, root, path, {
      ...(operation ? { operation } : {}), ...(workspaceId ? { workspaceId } : {}),
      ...(outputBinding ? { valueLossBinding: outputBinding, requireValueLossSync: true } : {}),
    })).ready
  }
  const outputOperations = outputRoot ? createCaseFileOperations({ output: outputRoot }, stage,
    (root, path, destination) => outputFresh(root, path, destination ? 'file_destination' : undefined),
    (root, location) => matchesCaseFolder(root, location.folder, location.folderIdentity, config.freshnessGate)) : undefined
  async function requireSeparateOutputRoot(targetRoot: string) {
    const { canonical: realRoot } = await ordinaryStorageRoot(targetRoot)
    const archives = Object.values(config.valueLossArchiveBindings ?? {})
    if (outputBinding) {
      const cloudPath = (binding: typeof outputBinding) => [binding.providerTopLevel, binding.providerPath]
        .join('/').normalize('NFC').toUpperCase()
      const destination = cloudPath(outputBinding)
      for (const archive of archives) {
        if (archive.providerAccountId !== outputBinding.providerAccountId) continue
        const source = cloudPath(archive)
        if (archive.providerFolderId === outputBinding.providerFolderId || destination === source
          || destination.startsWith(source + '/') || source.startsWith(destination + '/')) throw new CaseFilesError(409, 'root_conflict')
      }
    }
    const sources = [...Object.values(config.roots), ...archives.map(item => item.physicalRoot)]
    for (const source of sources) {
      const realSource = await nativeStoragePath(source)
      if (isUnderRoot(realSource, realRoot) || isUnderRoot(realRoot, realSource)) throw new CaseFilesError(409, 'root_conflict')
    }
  }
  async function archiveRoot(key: string) {
    const bindings = config.valueLossArchiveBindings
    const binding = bindings && Object.hasOwn(bindings, key) ? bindings[key] : undefined
    const root = options.technicalPilot
      ? (config.valueLossArchiveRootKeys?.includes(key) && Object.hasOwn(config.roots, key) ? config.roots[key] : undefined)
      : binding?.physicalRoot
    if (!root) throw new CaseFilesError(404, 'entry_not_found')
    if (!options.technicalPilot && (!isStableArchivePath(root) || Object.hasOwn(config.roots, key))) {
      throw new CaseFilesError(503, 'storage_unavailable')
    }
    if (binding && !options.technicalPilot) {
      const physical = await nativeStoragePath(root)
      for (const configured of Object.values(config.roots)) {
        const existing = await nativeStoragePath(configured)
        if (isUnderRoot(existing, physical) || isUnderRoot(physical, existing)) throw new CaseFilesError(409, 'root_conflict')
      }
    }
    return { root, binding: options.technicalPilot ? undefined : binding }
  }
  async function currentArchivePdf(source: { root: string; path: readonly string[]; modifiedAt: string; size: number }, signal?: AbortSignal) {
    const { root, binding } = await archiveRoot(source.root)
    const bytes = await readValueLossArchivePdf(root, source.path, source.modifiedAt, source.size, signal)
    if (binding) {
      const fresh = await checkCaseFreshness(config.freshnessGate, root, source.path.slice(0, -1).join('/'), {
        valueLossBinding: binding, archiveFile: source.path.at(-1)!,
      })
      if (!fresh.ready || fresh.archiveSha256 !== researchDigest(bytes)) throw new CaseFilesError(503, 'case_not_fresh')
    }
    return bytes
  }
  async function readResolution(
    resolution: NonNullable<ReturnType<typeof valueLossArchiveReportCommandSchema.parse>['resolution']>,
    reportSha256: string,
    vehicle: ParsedReport['vehicles'][number],
  ) {
    const { source, input } = resolution
    const bytes = await currentArchivePdf(source)
    const sourceSha256 = researchDigest(bytes)
    if (sourceSha256 === reportSha256) throw new CaseFilesError(422, 'research_binding_source_unverified')
    const verified = await runValueLossResearch({ kind: 'expert-report', bytes, options: { languageAssetDirectory: localOcrAssets() } })
    if (!('text' in verified)) throw new CaseFilesError(422, 'research_binding_source_unverified')
    const tokens = (value: string) => canonicalResearchText(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    const pageText = ' ' + tokens(verified.text.filter(line => line.page === input.page && line.method === 'pdf-text').map(line => line.text).join(' ')) + ' '
    const vins = [...new Set((vehicle.fields.vin ?? []).filter(field => field.valid).map(field => field.value))]
    const plates = [...new Set((vehicle.fields.plate ?? []).filter(field => field.valid).map(field => field.value))]
    const plate = plates.length === 1 ? /^(\d{2})([A-Z]{1,3})(\d{2,5})$/u.exec(plates[0]!) : null
    const identityMatches = vins.length
      ? vins.length === 1 && /^[A-HJ-NPR-Z0-9]{17}$/u.test(vins[0]!) && pageText.includes(' ' + vins[0] + ' ')
      : plate !== null && new RegExp(` ${plate[1]} *${plate[2]} *${plate[3]} `, 'u').test(pageText)
    if (!identityMatches || ![input.engine, input.fuel, input.type].every(value => tokens(value) && pageText.includes(' ' + tokens(value) + ' '))) {
      throw new CaseFilesError(422, 'research_binding_source_unverified')
    }
    return sourceSha256
  }
  const secret = Buffer.from(connection.secret)
  const operatorRecordName = (record: Buffer) =>
    'Talep-Araci-' + createHmac('sha256', secret).update('operator-claim-vehicle/1\0').update(record).digest('hex') + '.json'
  const powertrainRecordName = (record: Buffer) =>
    'Motor-Yakit-' + createHmac('sha256', secret).update('operator-powertrain/1\0').update(record).digest('hex') + '.json'
  async function readResearchFile(location: CaseFileLocation, path: readonly string[], limit: number, files = operations) {
    const { handle, info } = await files.download(location, path)
    try {
      if (info.size < 1 || info.size > limit) throw new CaseFilesError(413, 'invalid_length')
      const bytes = Buffer.alloc(info.size)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) throw new CaseFilesError(409, 'entry_changed')
        offset += bytesRead
      }
      const current = await handle.stat()
      if (current.size !== info.size || current.mtimeMs !== info.mtimeMs || current.ctimeMs !== info.ctimeMs) {
        throw new CaseFilesError(409, 'entry_changed')
      }
      return bytes
    } finally { await handle.close() }
  }
  const publishResearchFile = createResearchPublisher(operations, readResearchFile)
  const publishApplicationFile = outputOperations ? createResearchPublisher(outputOperations,
    (location, path, limit) => readResearchFile(location, path, limit, outputOperations)) : undefined
  let active = 0
  let researchActive = false
  let archivePreviews = 0
  const server = createServer({ requestTimeout: 125_000 }, (request, reply) => {
    const supplied = Buffer.from(typeof request.headers.authorization === 'string' ? request.headers.authorization.slice(7) : '')
    if (request.headers.host !== `127.0.0.1:${connection.port}` || request.headers['x-hb-office'] !== connection.organizationId
      || typeof request.headers.authorization !== 'string' || !request.headers.authorization.startsWith('Bearer ')
      || supplied.length !== secret.length || !timingSafeEqual(supplied, secret)) {
      return json(reply, 403, { code: 'forbidden' })
    }
    if (request.method !== 'POST' || !['/case-files', '/value-loss-archive', '/value-loss-archive/scan', '/value-loss-archive/report', '/value-loss-archive/inspect', '/value-loss-archive/pdf', '/value-loss-archive/verify', '/value-loss-output', '/value-loss-output/research'].includes(request.url ?? '')) return json(reply, 404, { code: 'not_found' })
    if (active >= 8) return json(reply, 429, { code: 'storage_busy' })
    active++
    let researchSlot = false
    const cancel = new AbortController()
    reply.once('close', () => { if (!reply.writableFinished) cancel.abort() })
    void (async () => {
      const binary = request.headers['content-type'] === 'application/octet-stream'
      const header = request.headers['x-hb-case-file-command']
      const value = binary && typeof header === 'string'
        ? Buffer.from(header, 'base64url').toString('utf8') : (await body(request, maxCommandBytes)).toString('utf8')
      let requestData: unknown
      try { requestData = JSON.parse(value) } catch { throw new CaseFilesError(400, 'invalid_command') }
      if (request.url === '/value-loss-output') {
        const input = valueLossApplicationOutputCommandSchema.safeParse(requestData)
        if (binary || !input.success) throw new CaseFilesError(400, 'invalid_command')
        if (!outputRoot) throw new CaseFilesError(404, 'entry_not_found')
        const targetRoot = outputRoot
        await requireSeparateOutputRoot(targetRoot)
        const { applicationId, workspaceId } = input.data
        const relativePath = 'application-' + applicationId
        const requireFresh = async () => {
          cancel.signal.throwIfAborted()
          if (!(outputBinding
            ? await outputFresh(targetRoot, relativePath, 'workspace', workspaceId)
            : await outputFresh(targetRoot, '', 'file_destination'))) {
            throw new CaseFilesError(503, 'case_not_fresh')
          }
        }
        await requireFresh()
        const result = await provisionCaseWorkspace(targetRoot, { relativePath, workspaceId, requiredSubdirectories: ['Arastirma'] }, {
          beforeCreate: requireFresh, onVerifying: requireFresh,
        })
        if (result.outcome !== 'verified') throw new CaseFilesError(409, result.errorCode ?? 'workspace_apply_failed')
        if (!await matchesCaseFolder(targetRoot, relativePath, { kind: 'workspace', workspaceId }, config.freshnessGate)) {
          throw new CaseFilesError(409, 'folder_identity_unverified')
        }
        return json(reply, 200, { workspaceId, relativePath })
      }
      if (request.url === '/value-loss-output/research') {
        const input = valueLossApplicationResearchCommandSchema.safeParse(requestData)
        if (binary || !input.success) throw new CaseFilesError(400, 'invalid_command')
        if (!outputRoot || !outputOperations || !publishApplicationFile) throw new CaseFilesError(404, 'entry_not_found')
        if (researchActive) throw new CaseFilesError(429, 'research_busy')
        researchActive = true
        researchSlot = true
        await requireSeparateOutputRoot(outputRoot)
        const { applicationId, workspaceId, owner, source, binding, operation, resolution, costSource } = input.data
        if (operation.action === 'accept' && (!operation.packageSha256 || !operation.damageRecord || !operation.decision
          || options.technicalPilot || !outputBinding)) throw new CaseFilesError(409, 'research_binding_required')
        const location: CaseFileLocation = { root: 'output', folder: 'application-' + applicationId,
          version: 1, folderIdentity: { kind: 'workspace', workspaceId } }
        if (!await matchesCaseFolder(outputRoot, location.folder, location.folderIdentity, config.freshnessGate)) {
          throw new CaseFilesError(409, 'folder_identity_unverified')
        }
        if (outputBinding && !await outputFresh(outputRoot, location.folder, 'workspace', workspaceId)) {
          throw new CaseFilesError(503, 'case_not_fresh')
        }
        const original = await currentArchivePdf(source, cancel.signal)
        if (researchDigest(original) !== binding.reportSha256) throw new CaseFilesError(409, 'entry_changed')
        const parsed = await runValueLossResearch({ kind: 'expert-report', bytes: original, options: { languageAssetDirectory: localOcrAssets() } })
        if (!('vehicles' in parsed) || !parsed.vehicles[binding.vehicleIndex] || parsed.totalLossEvidence.length
          || parsed.accidentDate.status === 'conflict') {
          throw new CaseFilesError(409, 'research_identity_unverified')
        }
        const conflict = parsed.vehicles[binding.vehicleIndex]?.powertrainConflict
        let resolutionProof: Buffer | undefined
        if (conflict) {
          if (!resolution || await readResolution(resolution, binding.reportSha256, parsed.vehicles[binding.vehicleIndex]!) !== resolution.sourceSha256) {
            throw new CaseFilesError(409, 'research_identity_unverified')
          }
          const { input: resolutionInput, sourceSha256 } = resolution
          resolutionProof = Buffer.from(JSON.stringify({
            ownerKind: 'value_loss_application', applicationId, binding, resolutionInput, sourceSha256,
          }))
        }
        const dates = parsed.accidentDate.value ?? null
        const fields = new Map(reportVehicleDetails(parsed, binding.vehicleIndex).fields.map(field => [field.key, field.value]))
        if (conflict && resolution) {
          fields.set('type', resolution.input.type)
          fields.set('engine', resolution.input.engine)
          fields.set('fuel', resolution.input.fuel)
        }
        const exact = (sourceValue: string | undefined, operatorValue: string) =>
          Boolean(sourceValue && canonicalResearchText(sourceValue) === canonicalResearchText(operatorValue))
        const path = ['Arastirma']
        const save = (name: string, bytes: Buffer) => publishApplicationFile(location, [...path, name], owner, bytes, cancel.signal)
        const damageContext = { organizationId: connection.organizationId, applicationId, entryId: binding.entryId,
          reportSha256: binding.reportSha256, vehicleIndex: binding.vehicleIndex }
        async function verifyDamageRecord(name: string) {
          const proof = await readResearchFile(location, [...path, name], 8192, outputOperations).catch((error: unknown) => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof CaseFilesError && [404, 413].includes(error.status)) {
              throw new CaseFilesError(409, 'research_binding_required')
            }
            throw error
          })
          let record
          try { record = JSON.parse(proof.toString('utf8')) } catch { throw new CaseFilesError(409, 'research_binding_required') }
          if (name !== bindingRecordName(secret, proof) || record.ownerKind !== 'value_loss_application' || record.version !== 1
            || record.status !== 'technical-review'
            || !Object.entries(damageContext).every(([key, value]) => record[key] === value)) {
            throw new CaseFilesError(409, 'research_binding_required')
          }
          return { proof, scope: { page: record.source.page, firstTablePage: record.scope.firstPage, lastTablePage: record.scope.lastPage,
            excerpt: record.source.excerpt } }
        }
        if (operation.action === 'bind-damage') {
          const hit = findDamageReviewSource(parsed, binding.vehicleIndex, operation)
          if (!hit) throw new CaseFilesError(422, 'research_binding_source_unverified')
          const chosen = parsed.vehicles[binding.vehicleIndex]!
          const dateSource = parsed.accidentDate.observations.find(item => item.valid && item.value === dates)?.source
          const proof = Buffer.from(JSON.stringify({
            version: 1, ownerKind: 'value_loss_application', ...damageContext, status: 'technical-review', operator: owner,
            source: { page: hit.page, box: hit.box, excerpt: operation.excerpt, reportVersion: parsed.version },
            scope: { firstPage: operation.firstTablePage, lastPage: operation.lastTablePage },
            vehicle: { role: chosen.role, page: chosen.heading.page, box: chosen.heading.box },
            accidentDay: dates,
            accidentDateSource: dateSource ? { page: dateSource.page, box: dateSource.box, method: dateSource.method } : null,
            costReconciliation: 'pending',
          }))
          const name = bindingRecordName(secret, proof)
          await save(name, proof)
          return json(reply, 200, valueLossApplicationDamageRecordSchema.parse({ name, status: 'technical-review' }))
        }
        if (operation.action === 'accept') {
          const { damageRecord, packageSha256, decision } = operation
          if (!damageRecord || !packageSha256 || !decision
            || ('reportCostPage' in decision && decision.reportCostPage > parsed.pageCount)) {
            throw new CaseFilesError(409, 'research_binding_source_unverified')
          }
          const name = 'Deger-Kaybi-Arastirma-' + packageSha256.slice(0, 24) + '.zip'
          const [damage, zip] = await Promise.all([
            verifyDamageRecord(damageRecord),
            readResearchFile(location, [...path, name], 82 * 1024 * 1024, outputOperations).catch((error: unknown) => {
              if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof CaseFilesError && [404, 413].includes(error.status)) {
                throw new CaseFilesError(409, 'research_package_changed')
              }
              throw error
            }),
          ])
          requireApplicationAcceptancePackage(zip, packageSha256, damageContext, damage.proof, resolutionProof)
          const basis = decision.costSource
          if ('entryId' in basis) {
            if (!costSource || basis.entryId === binding.entryId || basis.sha256 === binding.reportSha256) {
              throw new CaseFilesError(409, 'research_binding_source_unverified')
            }
            const cost = await currentArchivePdf(costSource, cancel.signal)
            if (researchDigest(cost) !== basis.sha256) throw new CaseFilesError(409, 'research_binding_source_unverified')
            const preview = await previewPdfBytes(cost, basis.page)
              .catch(() => { throw new CaseFilesError(409, 'research_binding_source_unverified') })
            if (preview.kind !== 'pdf' || preview.page !== basis.page) throw new CaseFilesError(409, 'research_binding_source_unverified')
          }
          return json(reply, 200, valueLossApplicationAcceptanceSchema.parse({
            status: 'accepted', packageSha256, binding, damageRecord, decision, approvedBy: owner, approvedAt: new Date().toISOString(),
          }))
        }
        if (operation.action === 'tsb') {
          const { vehicle, period } = operation.capture
          if (!exact(fields.get('brand'), vehicle.brand) || !exact(fields.get('type'), vehicle.type)
            || !exact(fields.get('modelYear'), String(vehicle.modelYear)) || (period.kind === 'historical' && dates !== period.day)) {
            throw new CaseFilesError(409, 'research_identity_unverified')
          }
          return json(reply, 200, await saveResearchTsb(operation.capture, save, 'single-file'))
        }
        const market = applicationMarket(binding, {
          list: async () => {
            try {
              return (await outputOperations.list(location, path)).entries.flatMap(entry => entry.kind === 'file' ? [entry.name] : [])
            } catch (error) {
              if (error instanceof CaseFilesError && error.code === 'entry_not_found') return []
              throw error
            }
          },
          read: name => readResearchFile(location, [...path, name], 16_384, outputOperations),
          save,
        })
        if (operation.action === 'market-candidates') {
          if (operation.items) await market.saveCandidates(operation.items, new Date().toISOString())
          return json(reply, 200, { items: await market.list() })
        }
        if (operation.action === 'listing') {
          const elapsed = Date.now() - Date.parse(operation.observedAt)
          if (elapsed < -30_000 || elapsed > 600_000) throw new CaseFilesError(409, 'research_capture_expired')
          const result = await saveResearchListing(operation.capture, save, operation.observedAt)
          await market.recordProof({ url: operation.capture.url, sha256: result.sha256, observedAt: operation.observedAt })
          return json(reply, 200, result)
        }
        const { vehicle, type } = operation
        if (!exact(fields.get('brand'), vehicle.brand) || !exact(fields.get('modelYear'), String(vehicle.modelYear))
          || !(exact(fields.get('model'), vehicle.model) || exact(fields.get('type'), vehicle.model) || exact(fields.get('type'), type ?? ''))
          || (type && fields.has('type') && !exact(fields.get('type'), type))
          || (fields.has('mileage') && !exact(fields.get('mileage'), String(vehicle.mileageKm)))
          || (['trim', 'engine', 'fuel', 'transmission', 'body'] as const).some(key => fields.has(key) && !exact(fields.get(key), vehicle[key]))) {
          throw new CaseFilesError(409, 'research_identity_unverified')
        }
        if (operation.action === 'listing-approval') {
          const { capture } = operation
          const now = new Date().toISOString()
          const link = parseManualListingUrl(capture.url)
          const previous = (await market.list()).find(item => {
            const current = parseManualListingUrl(item.url)
            return current && current.provider === link?.provider && current.id === link.id
          })
          if (capture.listingDate > now.slice(0, 10) || assessMarketSuitability(vehicle, capture) !== 'eligible') {
            throw new CaseFilesError(422, 'research_capture_invalid')
          }
          if (previous?.assessment === 'excluded' || previous?.availability === 'removed'
            || ((previous?.damageStatus === 'conflict' || previous?.priceStatus === 'conditional') && !capture.reviewNote)) {
            throw new CaseFilesError(422, 'research_capture_invalid')
          }
          await market.approve({ capture, operator: owner, observedAt: now })
          return json(reply, 200, { items: await market.list() })
        }
        const { code } = operation
        const fileAccess = {
          read: (parts: readonly string[], limit: number) => readResearchFile(location, parts, limit, outputOperations),
          list: async (parts: readonly string[]) => (await outputOperations.list(location, parts)).entries.flatMap(entry => entry.kind === 'file' ? [entry.name] : []),
        }
        const { summary, assets, comparables, evidenceUrls } = await readCaseResearchEvidence({
          path, accidentDay: dates, vehicle, ...(code ? { code } : {}), ...(type ? { type } : {}),
          ...(operation.scope ? { scope: operation.scope } : {}),
        }, fileAccess, new Date(), operation.action === 'package')
        if (operation.action === 'verify') return json(reply, 200, valueLossApplicationEvidenceSummarySchema.parse({
          ...summary, ...(operation.includeComparables ? { comparables, evidenceUrls } : {}),
        }))
        const complete = Object.values(summary).every(item => item.status === 'verified')
        if (complete === Boolean(operation.partial)) throw new CaseFilesError(409, 'research_evidence_incomplete')
        const damage = operation.damageRecord ? await verifyDamageRecord(operation.damageRecord) : undefined
        if (damage) assets['hasar-arac-bagi.json'] = damage.proof
        if (resolutionProof) assets['motor-yakit-dogrulamasi.json'] = resolutionProof
        const archive = buildCaseResearchZip({ ...assets, 'eksper-raporu.pdf': original }, {
          version: 1, ownerKind: 'value_loss_application', organizationId: connection.organizationId, applicationId,
          entryId: binding.entryId, reportSha256: binding.reportSha256, vehicleIndex: binding.vehicleIndex,
          accidentDay: dates, vehicle, summary, damageRowAssociation: 'review', caseAcceptance: 'pending', technicalPilot: Boolean(options.technicalPilot),
        }, !complete)
        if (!archive) throw new CaseFilesError(409, 'research_evidence_incomplete')
        await save(archive.name, archive.bytes)
        return json(reply, 200, valueLossApplicationResearchPackageSchema.parse({
          name: archive.name, sha256: archive.hash, summary, researchStatus: complete ? 'complete' : 'partial', acceptance: 'pending',
          context: { binding, damageRecord: operation.damageRecord, damageScope: damage?.scope,
            technicalPilot: Boolean(options.technicalPilot), filedBy: owner },
        }))
      }
      if (request.url === '/value-loss-archive' || request.url === '/value-loss-archive/scan') {
        const input = valueLossArchiveBrowseSchema.safeParse(requestData)
        if (binary || !input.success) throw new CaseFilesError(400, 'invalid_command')
        const { root, path } = input.data
        const { root: physical } = await archiveRoot(root)
        if (request.url.endsWith('/scan')) {
          if (path.length) throw new CaseFilesError(400, 'invalid_command')
          return json(reply, 200, await scanValueLossArchive(physical, cancel.signal))
        }
        return json(reply, 200, await browseValueLossArchive(physical, path, cancel.signal))
      }
      if (request.url === '/value-loss-archive/verify') {
        const input = valueLossArchivePdfPreviewCommandSchema.omit({ page: true }).required({ sha256: true }).safeParse(requestData)
        if (binary || !input.success) throw new CaseFilesError(400, 'invalid_command')
        const bytes = await currentArchivePdf(input.data, cancel.signal)
        if (researchDigest(bytes) !== input.data.sha256) throw new CaseFilesError(409, 'entry_changed')
        return json(reply, 200, { verified: true })
      }
      if (request.url === '/value-loss-archive/pdf') {
        const input = valueLossArchivePdfPreviewCommandSchema.safeParse(requestData)
        if (binary || !input.success) throw new CaseFilesError(400, 'invalid_command')
        const { root, path, modifiedAt, size, page, sha256 } = input.data
        if (archivePreviews >= 2) throw new CaseFilesError(429, 'storage_busy')
        archivePreviews++
        try {
          const bytes = await currentArchivePdf({ root, path, modifiedAt, size }, cancel.signal)
          const digest = researchDigest(bytes)
          if (sha256 && digest !== sha256) throw new CaseFilesError(409, 'entry_changed')
          cancel.signal.throwIfAborted()
          return json(reply, 200, { ...await previewPdfBytes(bytes, page), sha256: digest })
        } finally { archivePreviews-- }
      }
      if (request.url === '/value-loss-archive/report' || request.url === '/value-loss-archive/inspect') {
        const input = valueLossArchiveReportCommandSchema.safeParse(requestData)
        if (binary || !input.success) throw new CaseFilesError(400, 'invalid_command')
        const { root, path, modifiedAt, size, selection, resolution } = input.data
        if (researchActive) throw new CaseFilesError(429, 'research_busy')
        researchActive = true
        researchSlot = true
        const bytes = await currentArchivePdf({ root, path, modifiedAt, size }, cancel.signal)
        const result = await runValueLossResearch({ kind: 'expert-report', bytes, options: { languageAssetDirectory: localOcrAssets() } })
        if (!('vehicles' in result)) throw new CaseFilesError(422, 'research_report_unavailable')
        if (request.url.endsWith('/inspect')) {
          return json(reply, 200, valueLossArchiveInspectionResultSchema.parse({
            ...inspectArchiveDocument(result.text, result.vehicles.length > 0),
            sha256: result.sha256, parser: result.version + '/document-inspection-2',
          }))
        }
        if (selection) {
          const selected = result.vehicles[selection.vehicleIndex]
          if (selection.reportSha256 !== result.sha256 || !selected || !vehicleSources(selected).length) {
            throw new CaseFilesError(409, 'research_identity_unverified')
          }
        }
        const details = reportVehicleDetails(result, selection?.vehicleIndex)
        let powertrainResolution
        if (resolution) {
          if (!selection || !details.powertrainConflict?.length || result.totalLossEvidence.length || details.accidentDateConflict) {
            throw new CaseFilesError(409, 'research_identity_unverified')
          }
          const { sourceEntryId, ...operatorInput } = resolution.input
          const sourceSha256 = await readResolution(resolution, result.sha256, result.vehicles[selection.vehicleIndex]!)
          const proof = Buffer.from(JSON.stringify({ sourceEntryId, sourceSha256, selection, operatorInput }))
          powertrainResolution = { ...operatorInput, sourcePath: resolution.source.path, reportSha256: result.sha256,
            sourceSha256, record: powertrainRecordName(proof) }
        }
        return json(reply, 200, caseResearchReportResult.parse({
          ...details, ...(powertrainResolution ? { powertrainResolution } : {}),
          target: selection ? options.technicalPilot ? 'technical_pilot' : 'operator_confirmed' : 'review',
        }))
      }
      const parsed = caseFileAgentCommand.safeParse(requestData)
      if (!parsed.success || binary !== (parsed.data.action === 'chunk')) throw new CaseFilesError(400, 'invalid_command')
      const command = parsed.data
      const { location, path, action } = command
      if (config.valueLossArchiveRootKeys?.includes(location.root)) throw new CaseFilesError(404, 'entry_not_found')
      if (action === 'research-report' || action === 'research-evidence' || action === 'research-package' || action === 'research-tsb'
        || action === 'research-market' || action === 'research-binding') {
        if (researchActive) throw new CaseFilesError(429, 'research_busy')
        researchActive = true
        researchSlot = true
      }
      if (action === 'list') return json(reply, 200, await operations.list(location, path))
      if (action === 'preview') return json(reply, 200, await operations.preview(location, path, command.page))
      if (action === 'copy') return json(reply, 200, await operations.copy(location, path, command.source, command.names, cancel.signal))
      if (action === 'chunk') return json(reply, 200, await operations.upload(location, path, command.upload, command.offset, await body(request, caseFileChunkBytes)))
      if (action === 'finish') return json(reply, 200, await operations.finish(location, path, command.upload, cancel.signal))
      if (action === 'research-market') {
        return json(reply, 200, await saveResearchListing(command.capture,
          (name, bytes) => publishResearchFile(location, [...path, name], command.owner, bytes, cancel.signal)))
      }
      if (action === 'research-binding') {
        const bytes = await readResearchFile(location, command.reportPath, 24 * 1024 * 1024)
        if (researchDigest(bytes) !== command.reportSha256 || bytes.subarray(0, 5).toString() !== '%PDF-') {
          throw new CaseFilesError(409, 'entry_changed')
        }
        const evidence = await runValueLossResearch({ kind: 'expert-report', bytes, options: {
          languageAssetDirectory: localOcrAssets(),
          claim: { plate: command.plate, sourceSha256: researchDigest(Buffer.from(command.owner + ':' + command.reportSha256)) },
        } })
        if (!('vehicles' in evidence) || options.technicalPilot) throw new CaseFilesError(409, 'research_identity_unverified')
        let vehicleIndex = evidence.target.status === 'matched' ? evidence.target.vehicleIndex : -1
        if (command.operatorRecord) {
          const proof = await readResearchFile(location, [...command.reportPath.slice(0, -1), command.operatorRecord], 8192)
          if (command.operatorRecord !== operatorRecordName(proof)) throw new CaseFilesError(409, 'research_identity_unverified')
          const selection = JSON.parse(proof.toString('utf8'))
          if (selection.kind !== 'operator_claim_vehicle' || selection.approval !== 'operator-declaration'
            || selection.caseId !== command.caseId || JSON.stringify(selection.path) !== JSON.stringify(command.reportPath)
            || selection.selection?.reportSha256 !== command.reportSha256 || selection.selection.confirmed !== true
            || !Number.isSafeInteger(selection.selection.vehicleIndex)) throw new CaseFilesError(409, 'research_identity_unverified')
          vehicleIndex = selection.selection.vehicleIndex
        }
        const selected = evidence.vehicles[vehicleIndex]
        if (!selected) throw new CaseFilesError(409, 'research_identity_unverified')
        const needle = canonicalResearchText(command.excerpt)
        const hits = evidence.text.filter(line => line.page === command.page && line.method === 'pdf-text'
          && canonicalResearchText(line.text).includes(needle))
        if (hits.length !== 1 || command.lastTablePage > evidence.pageCount
          || (command.page !== selected.heading.page && (command.page < command.firstTablePage || command.page > command.lastTablePage))) {
          throw new CaseFilesError(422, 'research_binding_source_unverified')
        }
        const record = Buffer.from(JSON.stringify({
          version: 2, status: 'operator-confirmed', organizationId: connection.organizationId, caseId: command.caseId,
          reportPath: command.reportPath, reportSha256: command.reportSha256, vehicleIndex, operator: command.owner,
          source: { page: command.page, box: hits[0]!.box, excerpt: command.excerpt },
          scope: { firstPage: command.firstTablePage, lastPage: command.lastTablePage }, rowReconciliation: 'review',
        }, null, 2))
        const name = bindingRecordName(secret, record)
        await publishResearchFile(location, [...path, name], command.owner, record, cancel.signal)
        return json(reply, 200, { name })
      }
      if (action === 'research-tsb') {
        return json(reply, 200, await saveResearchTsb(command.capture,
          (name, bytes) => publishResearchFile(location, [...path, name], command.owner, bytes, cancel.signal)))
      }
      if (action === 'research-report') {
        if (!/\.pdf$/iu.test(path.at(-1) ?? '')) throw new CaseFilesError(400, 'research_pdf_required')
        const bytes = await readResearchFile(location, path, 24 * 1024 * 1024)
        if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new CaseFilesError(400, 'research_pdf_required')
        const result = await runValueLossResearch({ kind: 'expert-report', bytes, options: {
          ...(command.claim ? { claim: command.claim } : {}), languageAssetDirectory: localOcrAssets(),
        } })
        if (!('vehicles' in result)) throw new CaseFilesError(422, 'research_report_unavailable')
        const operator = command.operator
        let operatorRecord: string | undefined
        if (operator) {
          const { selection, caseId, owner } = operator
          const selected = result.vehicles[selection.vehicleIndex]
          if (result.sha256 !== selection.reportSha256 || !selected) {
            throw new CaseFilesError(409, 'research_identity_unverified')
          }
          const sources = vehicleSources(selected)
          if (!sources.length) throw new CaseFilesError(422, 'research_binding_source_unverified')
          const record = Buffer.from(JSON.stringify({ kind: 'operator_claim_vehicle', caseId, owner, path,
            approval: options.technicalPilot ? 'technical-pilot' : 'operator-declaration',
            selection: { vehicleIndex: selection.vehicleIndex, reportSha256: selection.reportSha256,
              confirmed: true, reason: selection.reason ?? 'Talep aracı oturum sahibi tarafından seçildi.' },
            sources, heading: selected.heading }))
          if (record.length > 8192) throw new CaseFilesError(422, 'research_binding_source_unverified')
          operatorRecord = operatorRecordName(record)
          await publishResearchFile(location, [...path.slice(0, -1), operatorRecord], owner, record, cancel.signal)
        }
        const index = operator?.selection.vehicleIndex ?? (result.target.status === 'matched' ? result.target.vehicleIndex : undefined)
        const details = reportVehicleDetails(result, index)
        const conflict = details.powertrainConflict
        let powertrainResolution
        if (command.resolution) {
          const { input, caseId, owner } = command.resolution
          if (!conflict || result.sha256 !== input.reportSha256 || result.totalLossEvidence.length
            || result.accidentDate.status === 'conflict' || !/\.pdf$/iu.test(input.sourcePath.at(-1) ?? '')) {
            throw new CaseFilesError(409, 'research_identity_unverified')
          }
          const source = await readResearchFile(location, input.sourcePath, 24 * 1024 * 1024)
          const sourceSha256 = researchDigest(source)
          if (source.subarray(0, 5).toString() !== '%PDF-' || sourceSha256 === result.sha256) {
            throw new CaseFilesError(422, 'research_binding_source_unverified')
          }
          const sourceReport = await runValueLossResearch({ kind: 'expert-report', bytes: source }).catch(() => undefined)
          if (!sourceReport || !('pageCount' in sourceReport) || sourceReport.pageCount < input.page) {
            throw new CaseFilesError(422, 'research_binding_source_unverified')
          }
          const proof = Buffer.from(JSON.stringify({ kind: 'operator_powertrain_resolution', caseId, owner,
            reportPath: path, vehicleIndex: index, input, conflict, sourceSha256 }))
          const record = powertrainRecordName(proof)
          await publishResearchFile(location, [...path.slice(0, -1), record], owner, proof, cancel.signal)
          powertrainResolution = { ...input, sourceSha256, record }
        }
        return json(reply, 200, caseResearchReportResult.parse({
          ...details, target: operatorRecord ? options.technicalPilot ? 'technical_pilot' : 'operator_confirmed' : index === undefined ? 'review' : 'matched',
          ...(operatorRecord ? { operatorRecord } : {}),
          ...(powertrainResolution ? { powertrainResolution } : {}),
        }))
      }
      if (action === 'research-evidence' || action === 'research-package') {
        const fileAccess = {
          read: (parts, limit) => readResearchFile(location, parts, limit),
          list: async parts => (await operations.list(location, parts)).entries.flatMap(entry => entry.kind === 'file' ? [entry.name] : []),
        } satisfies Parameters<typeof readCaseResearchEvidence>[1]
        const { summary, assets } = await readCaseResearchEvidence(command, fileAccess, new Date(), action === 'research-package')
        if (action === 'research-evidence') return json(reply, 200, caseResearchEvidenceResult.parse(summary))
        const complete = Object.values(summary).every(item => item.status === 'verified')
        if (complete === Boolean(command.partial)) throw new CaseFilesError(409, 'research_evidence_incomplete')
        const original = await fileAccess.read(command.reportPath, 24 * 1024 * 1024)
        const digest = researchDigest
        if (digest(original) !== command.reportSha256 || original.subarray(0, 5).toString() !== '%PDF-') {
          throw new CaseFilesError(409, 'entry_changed')
        }
        const claimHash = digest(Buffer.from(JSON.stringify(['case-research-package/1', command.caseId, command.plate, command.accidentDay])))
        const report = await runValueLossResearch({ kind: 'expert-report', bytes: original, options: {
          languageAssetDirectory: localOcrAssets(),
          ...(command.operatorRecord ? {} : { claim: { plate: command.plate, sourceSha256: claimHash } }),
        } })
        const operatorProof = command.operatorRecord
          ? await fileAccess.read([...command.reportPath.slice(0, -1), command.operatorRecord], 8192) : undefined
        const operatorRecord = operatorProof ? JSON.parse(operatorProof.toString('utf8')) : undefined
        if (operatorProof && (command.operatorRecord !== operatorRecordName(operatorProof)
          || operatorRecord?.kind !== 'operator_claim_vehicle'
          || (operatorRecord.approval === 'technical-pilot' && !options.technicalPilot) || operatorRecord.caseId !== command.caseId
          || JSON.stringify(operatorRecord.path) !== JSON.stringify(command.reportPath)
          || operatorRecord.selection?.reportSha256 !== command.reportSha256
          || operatorRecord.selection.confirmed !== true
          || !Number.isSafeInteger(operatorRecord.selection.vehicleIndex)
          || typeof operatorRecord.selection.reason !== 'string' || operatorRecord.selection.reason.trim().length < 10)) {
          throw new CaseFilesError(409, 'research_identity_unverified')
        }
        if (!('vehicles' in report) || (!operatorRecord && report.target.status !== 'matched')
          || (report.accidentDate.value && report.accidentDate.value !== command.accidentDay)
          || report.accidentDate.status === 'conflict' || report.totalLossEvidence.length) throw new CaseFilesError(409, 'research_identity_unverified')
        const vehicleIndex = operatorRecord?.selection.vehicleIndex
          ?? (report.target.status === 'matched' ? report.target.vehicleIndex : -1)
        const selected = report.vehicles[vehicleIndex]
        if (!selected
          || (operatorRecord?.approval && (JSON.stringify(operatorRecord.sources) !== JSON.stringify(vehicleSources(selected))
            || JSON.stringify(operatorRecord.heading) !== JSON.stringify(selected.heading)))) throw new CaseFilesError(409, 'research_identity_unverified')
        const bindingProof = command.bindingRecord
          ? await fileAccess.read([...command.path, command.bindingRecord], 8192).catch(error => {
            if (!(error instanceof CaseFilesError) || error.status !== 404) throw error
            throw new CaseFilesError(409, 'research_binding_required')
          }) : undefined
        if (bindingProof && !matchesBindingRecord(secret, command.bindingRecord!, bindingProof, {
          organizationId: connection.organizationId, caseId: command.caseId, reportPath: command.reportPath,
          reportSha256: command.reportSha256, vehicleIndex,
        })) throw new CaseFilesError(409, 'research_binding_required')
        const caseAcceptance = researchCaseAcceptance(complete, Boolean(bindingProof), Boolean(command.finalAcceptance), Boolean(options.technicalPilot))
        if (bindingProof) assets['hasar-arac-bagi.json'] = bindingProof
        let resolved
        if (selected.powertrainConflict) {
          if (!command.powertrainRecord) throw new CaseFilesError(409, 'research_identity_unverified')
          const proof = await fileAccess.read([...command.reportPath.slice(0, -1), command.powertrainRecord], 16_384)
          if (command.powertrainRecord !== powertrainRecordName(proof)) throw new CaseFilesError(409, 'research_identity_unverified')
          const record = JSON.parse(proof.toString('utf8'))
          const input = caseResearchPowertrainResolution.safeParse(record?.input)
          if (!input.success || record.kind !== 'operator_powertrain_resolution' || record.caseId !== command.caseId
            || record.vehicleIndex !== vehicleIndex || JSON.stringify(record.reportPath) !== JSON.stringify(command.reportPath)
            || input.data.reportSha256 !== command.reportSha256) throw new CaseFilesError(409, 'research_identity_unverified')
          const source = await fileAccess.read(input.data.sourcePath, 24 * 1024 * 1024)
          if (record.sourceSha256 !== digest(source)) throw new CaseFilesError(409, 'entry_changed')
          resolved = input.data
          assets['motor-yakit-dogrulamasi.json'] = proof
        }
        const sourceTokens = operatorRecord ? canonicalResearchText(operatorRecord.selection.excerpt ?? '').split(/[^\p{L}\p{N}]+/u) : []
        const excerptSupports = (value: string) => {
          const words = canonicalResearchText(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean)
          return words.length > 0 && words.every(word => sourceTokens.includes(word))
        }
        if (operatorRecord && ((!selected.fields.brand?.length && !excerptSupports(command.vehicle.brand))
          || (!selected.fields.type?.length && !excerptSupports(command.vehicle.model)))) {
          throw new CaseFilesError(409, 'research_identity_unverified')
        }
        const exact = (field: 'brand' | 'model' | 'modelYear' | 'trim' | 'type' | 'engine' | 'fuel' | 'transmission' | 'body' | 'mileage', ...values: string[]) => {
          const observations = selected?.fields[field] ?? []
          const accepted = values.map(canonicalResearchText)
          return observations.every(observation => observation.valid && accepted.includes(canonicalResearchText(observation.value)))
        }
        if (!exact('brand', command.vehicle.brand) || !exact('modelYear', String(command.vehicle.modelYear)) || !exact('trim', command.vehicle.trim)
          || (resolved ? canonicalResearchText(resolved.type) !== canonicalResearchText(command.type ?? '')
            || canonicalResearchText(resolved.engine) !== canonicalResearchText(command.vehicle.engine)
            || canonicalResearchText(resolved.fuel) !== canonicalResearchText(command.vehicle.fuel)
            : !exact('type', command.vehicle.model, ...(command.type ? [command.type] : []))
              || !exact('engine', command.vehicle.engine) || !exact('fuel', command.vehicle.fuel))
          || !exact('model', command.vehicle.model) || !exact('transmission', command.vehicle.transmission)
          || !exact('body', command.vehicle.body)
          || !exact('mileage', String(command.vehicle.mileageKm))) {
          throw new CaseFilesError(409, 'research_identity_unverified')
        }
        assets['eksper-raporu.pdf'] = original
        if (cancel.signal.aborted) throw new CaseFilesError(409, 'research_cancelled')
        const packed = buildCaseResearchZip(assets, {
          version: 1, caseId: command.caseId, accidentDay: command.accidentDay, vehicle: command.vehicle,
          archivedBy: command.owner, reportSha256: command.reportSha256, summary,
          costs: report.costReconciliation.status, caseAcceptance,
          damageRowAssociation: bindingProof ? 'operator-confirmed' : 'review',
          vehicleVerification: operatorRecord ?? { kind: 'case_plate_match' },
        }, command.partial)
        if (!packed) throw new CaseFilesError(409, 'research_evidence_incomplete')
        const { bytes: zip, hash, name } = packed
        const prefix = name.slice(0, -4)
        for (const [source, bytes] of Object.entries(assets)) {
          if (source.endsWith('/ekran.png')) {
            await publishResearchFile(location, [prefix + '-' + source.split('/')[0] + '.png'], command.owner, Buffer.from(bytes), cancel.signal)
          }
        }
        await publishResearchFile(location, [name], command.owner, zip, cancel.signal)
        return json(reply, 200, { name, sha256: hash })
      }
      const { handle, info } = await operations.download(location, path)
      try {
        const etag = '"' + createHash('sha256').update([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':')).digest('hex') + '"'
        const range = !request.headers['if-range'] || request.headers['if-range'] === etag ? request.headers.range : undefined
        const matched = typeof range === 'string' ? /^bytes=(\d+)-(\d*)$/u.exec(range) : null
        const start = matched ? Number(matched[1]) : 0
        const end = matched && matched[2] ? Math.min(Number(matched[2]), info.size - 1) : info.size - 1
        if (range && (!matched || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end)) {
          reply.writeHead(416, { 'content-range': `bytes */${info.size}`, 'cache-control': 'no-store' })
          return reply.end()
        }
        reply.writeHead(matched ? 206 : 200, {
          'content-type': 'application/octet-stream', 'content-length': Math.max(0, end - start + 1), 'accept-ranges': 'bytes', etag,
          'cache-control': 'no-store', ...(matched ? { 'content-range': `bytes ${start}-${end}/${info.size}` } : {}),
        })
        if (!info.size) return reply.end()
        await pipeline(handle.createReadStream({ start, end, autoClose: false }), reply)
      } finally { await handle.close() }
    })().catch((error: unknown) => {
      if (reply.destroyed) return
      if (reply.headersSent) { reply.destroy(); return }
      if (error instanceof CaseFilesError) return json(reply, error.status, { code: error.code })
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return json(reply, 404, { code: 'entry_not_found' })
      json(reply, 503, { code: 'storage_unavailable' })
    }).finally(() => {
      if (researchSlot) researchActive = false
      active--
    })
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(connection.port, '127.0.0.1', resolve)
    })
  } catch (error) { await rm(stage, { recursive: true, force: true }); throw error }
  const expiry = setInterval(() => { void Promise.all([operations.removeExpired(), outputOperations?.removeExpired()]).catch(() => console.error('Case file transfer cleanup failed')) }, 60_000)
  expiry.unref()
  return async () => {
    clearInterval(expiry)
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections() })
    await rm(stage, { recursive: true, force: true })
  }
}
