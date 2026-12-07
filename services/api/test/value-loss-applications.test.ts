import { expect, it } from 'vitest'
import { assertTestDatabaseUrl, createDatabasePool, runMigrations, uuidv7 } from '@hasarbotu/database'
import { createValueLossApplicationStore } from '../src/value-loss-applications/store.js'
import { buildApp, hashPassword } from '../src/index.js'
import { mkdtemp, mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { startCaseFileServer } from '../../file-agent/src/case-file-server.js'

const url = '/api/v1/value-loss-applications'
const testUrl = process.env.TEST_DATABASE_URL

it.skipIf(!testUrl)('upgrades existing data and isolates retry-safe independent applications', async () => {
  const config = assertTestDatabaseUrl(testUrl!)
  const pool = createDatabasePool({ config })
  const root = await mkdtemp(join(tmpdir(), 'hb-application-api-'))
  const organizations = [uuidv7(), uuidv7()]
  const socket = createServer()
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve))
  const address = socket.address()
  if (!address || typeof address === 'string') throw new Error('No test socket')
  await new Promise<void>(resolve => socket.close(() => resolve()))
  const agent = { organizationId: organizations[0]!, port: address.port, secret: randomBytes(32).toString('hex') }
  const app = buildApp({ loggerEnabled: false, auth: { pool, cookieSecure: false }, caseFiles: agent })
  let stopAgent: Awaited<ReturnType<typeof startCaseFileServer>> | undefined
  try {
    const archive = join(root, 'archive')
    const output = join(root, 'output')
    await mkdir(archive)
    await mkdir(output)
    const gate = join(root, 'freshness.mjs')
    await writeFile(gate, "console.log(JSON.stringify({ CaseStatus: 'ready' }))")
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public')
    await runMigrations({ databaseUrl: config.url, count: 81, quiet: true })
    const password = 'Synthetic-Application-2026!'
    const hash = await hashPassword(password)
    for (const [index, organization] of organizations.entries()) {
      const user = uuidv7()
      await pool.query('INSERT INTO organizations(id,code,name) VALUES($1,$2,$2)', [organization, 'synthetic-' + index])
      await pool.query('INSERT INTO users(id,organization_id,email,display_name,password_hash) VALUES($1,$2,$3,$3,$4)', [user, organization, `expert${index}@application.test`, hash])
      await pool.query("INSERT INTO user_roles(user_id,role_id) SELECT $1,id FROM roles WHERE code='expert'", [user])
    }
    const oldCase = uuidv7()
    await pool.query("INSERT INTO cases(id,organization_id,office_year,office_sequence,office_number,case_type,workflow_stage,plate,plate_normalized) VALUES($1,$2,2026,1,'2026/1','traffic','new_notification','34 TEST 1','34TEST1')", [oldCase, organizations[0]])
    await runMigrations({ databaseUrl: config.url, quiet: true })
    await pool.query("INSERT INTO storage_roots(id,organization_id,root_key,label) VALUES($1,$2,'archive','Archive')", [uuidv7(), organizations[0]])
    await pool.query("INSERT INTO value_loss_archive_roots(organization_id,root_key) VALUES($1,'archive')", [organizations[0]])
    stopAgent = await startCaseFileServer({
      roots: { archive }, valueLossArchiveRootKeys: ['archive'],
      agentId: '', agentSecret: '', apiBaseUrl: '', leaseSeconds: 120, pollIntervalMs: 5000,
      freshnessGate: { toolPath: gate, topLevelFolderName: 'test', pcloudLocalDatabasePath: root, attestationStoreDirectory: root },
    }, agent, { technicalPilot: true, pilotApplicationOutputRoot: output })
    await mkdir(join(archive, 'Düzensiz'))
    await writeFile(join(archive, 'Root.pdf'), '%PDF-fixture')
    await writeFile(join(archive, 'Düzensiz', 'Nested.pdf'), '%PDF-fixture')
    const [headers, foreignHeaders] = await Promise.all(organizations.map(async (_, index) => {
      const login = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: `expert${index}@application.test`, password } })
      expect(login.statusCode).toBe(200)
      return { cookie: String(login.headers['set-cookie']).split(';')[0]! }
    }))
    const payload = { requestKey: uuidv7(), externalReference: 'SYNTHETIC-1' }
    const create = (body = payload) => app.inject({ method: 'POST', url, headers, payload: body })
    const [first, replay] = await Promise.all([create(), create()])
    expect(first.statusCode).toBe(200)
    expect(replay.json()).toEqual(first.json())
    const { id } = first.json()
    expect((await create({ ...payload, externalReference: 'DIFFERENT' })).statusCode).toBe(409)
    expect((await app.inject({ url: url + '/' + id, headers: foreignHeaders })).statusCode).toBe(404)
    expect((await app.inject({ url, headers: foreignHeaders })).json().items).toEqual([])
    expect((await app.inject({ url: url + '?search=SYNTHETIC-1', headers })).json().items).toHaveLength(1)
    expect((await pool.query("SELECT 1 FROM audit_events WHERE resource_id=$1 AND action='value_loss_application.created'", [id])).rowCount).toBe(1)
    expect((await pool.query('SELECT id FROM cases')).rows).toEqual([{ id: oldCase }])
    const browse = async (path: string[]) => {
      const result = await app.inject({ method: 'POST', url: url + '/archive/browse', headers, payload: { root: 'archive', path } })
      expect(result.statusCode).toBe(200)
      return result.json().entries
    }
    const rootEntries = await browse([])
    const folder = rootEntries.find((entry: { kind: string }) => entry.kind === 'folder')
    const rootDocument = rootEntries.find((entry: { kind: string }) => entry.kind === 'document')
    const [nestedDocument] = await browse([folder.name])
    const scan = await app.inject({ method: 'POST', url: url + '/archive/scan', headers, payload: { root: 'archive', path: [] } })
    expect(scan.statusCode).toBe(200)
    expect(scan.json()).toMatchObject({ truncated: false, equalSizeGroups: 1, folders: [{ path: [] }, { path: [folder.name] }] })
    expect((await app.inject({ method: 'POST', url: url + '/archive/scan', headers: foreignHeaders, payload: { root: 'archive', path: [] } })).statusCode).toBe(404)
    const folderPayload = { requestKey: uuidv7(), externalReference: 'FOLDER', folder: {
      root: 'archive', path: [folder.name], modifiedAt: folder.modifiedAt, confirmed: true,
    } }
    const [fromFolder, sameFolderRequest] = await Promise.all([create(folderPayload), create(folderPayload)])
    expect(fromFolder.statusCode).toBe(200)
    expect(sameFolderRequest.json()).toEqual(fromFolder.json())
    expect((await app.inject({ url: url + '/' + fromFolder.json().id + '/sources', headers })).json().sources).toHaveLength(1)
    const second = await create({ ...payload, requestKey: uuidv7() })
    const link = (applicationId: string, path: string[], entry: { kind: string; modifiedAt: string; size: number | null }, confirmed = true) =>
      app.inject({ method: 'POST', url: url + '/' + applicationId + '/sources', headers, payload: {
        root: 'archive', path, kind: entry.kind, modifiedAt: entry.modifiedAt, ...(entry.size === null ? {} : { size: entry.size }), confirmed,
      } })
    expect((await link(id, [folder.name], folder, false)).statusCode).toBe(400)
    expect((await link(id, [folder.name], folder)).json().sources).toHaveLength(1)
    expect((await link(second.json().id, [folder.name], folder)).json().sources).toHaveLength(1)
    expect((await link(id, [rootDocument.name], rootDocument)).json().sources).toHaveLength(2)
    expect((await link(second.json().id, [rootDocument.name], rootDocument)).json().sources).toHaveLength(2)
    expect((await link(id, [folder.name, nestedDocument.name], nestedDocument)).json().sources).toHaveLength(3)
    expect((await link(id, [folder.name, nestedDocument.name], nestedDocument)).json().sources).toHaveLength(3)
    expect((await pool.query("SELECT 1 FROM audit_events WHERE resource_id=$1 AND action='value_loss_application.source_linked'", [id])).rowCount).toBe(3)
    const typesRoute = url + '/' + id + '/document-types'
    const typeList = await app.inject({ url: typesRoute, headers })
    expect(typeList.statusCode).toBe(200)
    const linkedRoot = (await app.inject({ url: url + '/' + id + '/sources', headers })).json().sources
      .find((source: { path: string }) => source.path === rootDocument.name)
    const observed = typeList.json().documents.find((document: { entryId: string }) => document.entryId === linkedRoot.id)
    expect(observed.documentType).toBeNull()
    const setType = (documentType: string, previousType: string | null, session = headers) => app.inject({
      method: 'POST', url: typesRoute, headers: session, payload: { ...observed, documentType, previousType },
    })
    expect((await setType('expert-report', null, foreignHeaders)).statusCode).toBe(404)
    expect((await setType('expert-report', null)).statusCode).toBe(200)
    expect((await setType('registration', null)).statusCode).toBe(409)
    expect((await setType('registration', 'expert-report')).statusCode).toBe(200)
    const persisted = await app.inject({ url: typesRoute, headers })
    expect(persisted.json().documents).toContainEqual({ ...observed, documentType: 'registration' })
    expect((await app.inject({ url: url + '/' + second.json().id + '/document-types', headers })).json().documents)
      .toEqual([expect.objectContaining({ entryId: linkedRoot.id, documentType: null })])
    expect((await app.inject({ url: url + '/' + id + '/sources/' + linkedRoot.id + '/pdf?observationId=' + observed.observationId, headers: foreignHeaders })).statusCode).toBe(404)
    const [actor] = (await pool.query<{ id: string }>('SELECT id FROM users WHERE organization_id=$1', [organizations[0]])).rows
    const { createHash } = await import('node:crypto')
    const reportSha256 = createHash('sha256').update('%PDF-fixture').digest('hex')
    const market = (applicationId: string, session = headers) => app.inject({ method: 'POST',
      url: url + '/' + applicationId + '/market-discovery', headers: session,
      payload: { reportSha256, entryId: linkedRoot.id, vehicleIndex: 0 },
    })
    expect((await market(id)).statusCode).toBe(404)
    await createValueLossApplicationStore(pool).recordVehicleVerification({
      organizationId: organizations[0]!, actorUserId: actor!.id, requestId: 'synthetic-market-source',
    }, id, linkedRoot.id, 0, {
      sha256: reportSha256, target: 'technical_pilot', accidentDate: null, accidentDateConflict: false, pendingRegions: 0,
      vehicles: [{ role: 'insured', page: 1, selected: true }],
      fields: [{ key: 'brand', value: 'Toyota', page: 1 }, { key: 'model', value: 'Corolla', page: 1 },
        { key: 'modelYear', value: '2022', page: 1 }],
    })
    const acceptanceRequest = { binding: { reportSha256, entryId: linkedRoot.id, vehicleIndex: 0 },
      operation: { action: 'accept', damageRecord: `Hasar-Arac-Bagi-${'1'.repeat(64)}.json` } }
    const accept = (session = headers) => app.inject({ method: 'POST', url: url + '/' + id + '/research', headers: session, payload: acceptanceRequest })
    expect(await accept()).toMatchObject({ statusCode: 409 })
    expect(await accept(foreignHeaders)).toMatchObject({ statusCode: 404 })
    await writeFile(join(archive, 'Root.pdf'), '%PDF-changed fixture')
    expect((await link(second.json().id, [rootDocument.name], rootDocument)).statusCode).toBe(409)
    const refreshed = (await browse([])).find((entry: { name: string }) => entry.name === rootDocument.name)
    expect((await link(id, [rootDocument.name], refreshed)).json().sources).toHaveLength(3)
    expect((await market(id)).statusCode).toBe(409)
    expect((await market(second.json().id)).statusCode).toBe(404)
    expect((await market(id, foreignHeaders)).statusCode).toBe(404)
    expect((await setType('other', 'registration')).statusCode).toBe(409)
    expect((await app.inject({ url: url + '/' + id + '/sources/' + linkedRoot.id + '/pdf?observationId=' + observed.observationId, headers })).statusCode).toBe(409)
    const updatedTypes = (await app.inject({ url: typesRoute, headers })).json().documents
    expect(updatedTypes.find((document: { entryId: string }) => document.entryId === linkedRoot.id).documentType).toBeNull()
    expect(await createValueLossApplicationStore(pool).linkSource({
      organizationId: organizations[0]!, actorUserId: actor!.id, requestId: 'synthetic-stale-relink',
    }, id, { root: 'archive', path: rootDocument.name, kind: 'document', modifiedAt: rootDocument.modifiedAt, size: rootDocument.size },
    undefined, observed.observationId)).toBe(false)
    expect((await pool.query('SELECT 1 FROM value_loss_application_source_observations WHERE application_id=$1', [id])).rowCount).toBe(4)
    expect((await app.inject({ url: url + '/' + id + '/sources', headers: foreignHeaders })).statusCode).toBe(404)
    const linkCase = (caseId: string) => app.inject({ method: 'POST', url: url + '/' + id + '/case-links', headers, payload: { caseId } })
    expect((await linkCase(uuidv7())).statusCode).toBe(404)
    expect((await linkCase(oldCase)).json().cases).toEqual([{ id: oldCase, officeNumber: '2026/1' }])
    expect((await linkCase(oldCase)).json().cases).toHaveLength(1)
    const status = (previousStatus: string, nextStatus: string) => app.inject({
      method: 'POST', url: url + '/' + id + '/status', headers, payload: { previousStatus, status: nextStatus },
    })
    expect((await status('registered', 'review')).json().status).toBe('review')
    expect((await status('registered', 'review')).statusCode).toBe(200)
    expect((await status('registered', 'archived')).statusCode).toBe(409)
    const history = await app.inject({ url: url + '/' + id + '/history', headers })
    expect(history.json().events.filter((event: { action: string }) => event.action.endsWith('.status_changed'))).toHaveLength(1)
    const calculation = '/calculation'
    const example = {
      accidentDate: '2026-10-01', vehicleType: 'OTOMOBİL', workbookVersion: 2, calculationBasis: 'reference',
      modelYear: 2024, usageValue: 1500, marketValueMinor: 100_000_000, damageAmountMinor: 10_000_000,
      previousDamageCount: 0, commercialOrRental: false, vehicleCondition: 'normal',
      postRepairMarketValueMinor: null, faultRateBasisPoints: null, parts: [], partSelections: [],
    }
    const applicationCalc = url + '/' + id + calculation
    const previousCalc = await app.inject({ method: 'POST', url: '/api/v1/cases/' + oldCase + '/traffic-value-loss/calculate/preview', headers, payload: example })
    const savedCalc = await app.inject({ method: 'POST', url: applicationCalc, headers, payload: example })
    expect(previousCalc.statusCode).toBe(200)
    expect(savedCalc.statusCode).toBe(200)
    expect(savedCalc.json()).toEqual(previousCalc.json())
    expect(savedCalc.json().amountMinor).toBe(1_500_000)
    expect((await app.inject({ method: 'POST', url: applicationCalc, headers, payload: example })).statusCode).toBe(200)
    expect((await pool.query('SELECT 1 FROM value_loss_application_calculations WHERE application_id=$1', [id])).rowCount).toBe(1)
    expect((await app.inject({ url: applicationCalc, headers: foreignHeaders })).statusCode).toBe(404)
    expect((await app.inject({ url: applicationCalc, headers })).json().calculation.result).toEqual(savedCalc.json())
    const outputRoute = (applicationId: string) => url + '/' + applicationId + '/output'
    const prepare = (applicationId: string) => app.inject({ method: 'POST', url: outputRoute(applicationId), headers })
    expect((await app.inject({ method: 'POST', url: outputRoute(id), headers: foreignHeaders })).statusCode).toBe(404)
    const firstOutput = await prepare(id)
    expect(firstOutput.statusCode).toBe(200)
    expect((await prepare(id)).json()).toEqual(firstOutput.json())
    const secondId = second.json().id
    await writeFile(gate, "console.log(JSON.stringify({ CaseStatus: 'unknown' }))")
    expect((await prepare(secondId)).statusCode).toBe(503)
    const workspace = (applicationId: string, requestHeaders = headers) =>
      app.inject({ url: url + '/' + applicationId + '/workspace', headers: requestHeaders })
    expect((await workspace(id)).json()).toMatchObject({
      output: firstOutput.json(), vehicle: { report: { target: 'technical_pilot' }, damageRecord: null },
    })
    expect((await workspace(secondId)).json()).toEqual({ output: null, vehicle: null })
    expect((await workspace(id, foreignHeaders)).statusCode).toBe(404)
    expect(await readdir(output)).toEqual(['application-' + id])
    await writeFile(gate, "console.log(JSON.stringify({ CaseStatus: 'ready' }))")
    await symlink(join(output, 'application-' + id), join(output, 'application-' + secondId), process.platform === 'win32' ? 'junction' : 'dir')
    expect((await prepare(secondId)).statusCode).toBe(409)
    expect(await readdir(join(output, 'application-' + id))).toEqual(['.hasarbotu-workspace.json', 'Arastirma'])

    const store = createValueLossApplicationStore(pool)
    const auditActor = { organizationId: organizations[0]!, actorUserId: actor!.id, requestId: 'synthetic-acceptance' }
    const binding = { ...acceptanceRequest.binding, reportSha256: createHash('sha256').update('%PDF-changed fixture').digest('hex') }
    const costEntry = (await store.listDocumentTypes(organizations[0]!, id)).find(item => item.entryId !== linkedRoot.id)!
    const packageSha256 = '2'.repeat(64)
    const { damageRecord } = acceptanceRequest.operation
    const decision = {
      confirmed: true as const, repairAmountKurus: 2_100_000, reportCostPage: 2, reason: 'Synthetic repair reconciliation',
      costSource: { entryId: costEntry.entryId, observationId: costEntry.observationId, sha256: '3'.repeat(64), page: 1 },
    }
    const approval = { status: 'accepted' as const, packageSha256, binding, damageRecord, decision,
      approvedBy: actor!.id, approvedAt: '2026-12-06T10:00:00.000Z' }
    const operation = { action: 'accept', packageSha256, damageRecord, decision }
    const researchPath = url + '/' + id + '/research'
    const submit = (changes = {}, session = headers) => app.inject({ method: 'POST', url: researchPath, headers: session,
      payload: { binding, operation: { ...operation, ...changes } } })
    expect((await submit()).json()).toEqual({ code: 'research_evidence_incomplete' })
    const packed = {
      name: `Deger-Kaybi-Arastirma-${packageSha256.slice(0, 24)}.zip`, sha256: packageSha256,
      summary: { currentTsb: { status: 'verified' as const }, historicalTsb: { status: 'verified' as const }, market: { status: 'verified' as const, count: 3 } },
      researchStatus: 'complete' as const, acceptance: 'pending' as const,
      context: { binding, damageRecord, technicalPilot: true, filedBy: uuidv7() },
    }
    expect((await app.inject({ url: researchPath, headers })).json()).toEqual({ package: null })
    const { context: packageContext, ...legacyPackage } = packed
    await store.recordPackage(auditActor, id, legacyPackage)
    await store.recordPackage(auditActor, id, packed)
    expect((await store.latestPackage(organizations[0]!, id))?.context).toEqual({ ...packageContext, filedBy: actor!.id })
    expect((await submit()).json()).toEqual({ code: 'research_binding_required' })
    const verifiedReport = {
      sha256: binding.reportSha256, target: 'operator_confirmed' as const, accidentDate: '2026-10-01', accidentDateConflict: false,
      pendingRegions: 0, vehicles: [{ role: 'insured' as const, page: 1, selected: true }], fields: [],
    }
    await store.recordVehicleVerification(auditActor, id, binding.entryId, binding.vehicleIndex, verifiedReport)
    await store.recordDamageReview(auditActor, id, binding, damageRecord)
    const secondReport = { ...verifiedReport, sha256: '5'.repeat(64) }
    await store.recordVehicleVerification(auditActor, id, binding.entryId, binding.vehicleIndex, secondReport)
    expect((await workspace(id)).json()).toMatchObject({ vehicle: { report: { sha256: secondReport.sha256 }, damageRecord: null } })
    await store.recordVehicleVerification(auditActor, id, binding.entryId, binding.vehicleIndex, verifiedReport)
    expect((await workspace(id)).json()).toMatchObject({
      output: firstOutput.json(),
      vehicle: { entryId: binding.entryId, report: { sha256: binding.reportSha256, target: 'operator_confirmed' }, damageRecord },
    })
    await pool.query(`UPDATE value_loss_application_packages SET details=jsonb_set(details,'{context,technicalPilot}','false')
      WHERE organization_id=$1 AND application_id=$2 AND sha256=$3`, [organizations[0], id, packageSha256])
    expect((await submit()).json()).toEqual({ code: 'research_independent_approval_required' })
    const writerId = uuidv7()
    await pool.query('INSERT INTO users(id,organization_id,email,display_name,password_hash) VALUES($1,$2,$3,$3,$4)',
      [writerId, organizations[0], 'writer@application.test', hash])
    await pool.query("INSERT INTO user_roles(user_id,role_id) SELECT $1,id FROM roles WHERE code='case_manager'", [writerId])
    const writerLogin = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'writer@application.test', password } })
    expect(writerLogin.statusCode).toBe(200)
    await pool.query(`UPDATE value_loss_application_packages SET details=jsonb_set(details,'{context,filedBy}',to_jsonb($4::text))
      WHERE organization_id=$1 AND application_id=$2 AND sha256=$3`, [organizations[0], id, packageSha256, writerId])
    expect((await submit({}, { cookie: String(writerLogin.headers['set-cookie']).split(';')[0]! })).statusCode).toBe(403)
    expect((await submit({}, foreignHeaders)).statusCode).toBe(404)
    expect((await submit({ packageSha256: '4'.repeat(64) })).statusCode).toBe(409)
    expect((await submit({ decision: { ...decision, costSource: { ...decision.costSource, observationId: uuidv7() } } })).statusCode).toBe(409)
    const reportDecision = { ...decision, costSource: { kind: 'report' as const } }
    const manualDecision = {
      confirmed: true as const, repairAmountKurus: 11_435_945,
      reason: 'Synthetic reason for entering the repair amount manually.', costSource: { kind: 'manual' as const },
    }
    await stopAgent()
    const validationAgent = createHttpServer(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk)
      const command = JSON.parse(Buffer.concat(chunks).toString())
      const expectedDocument = 'kind' in command.operation.decision.costSource ? undefined : nestedDocument.name
      if (command.owner !== actor!.id || command.costSource?.path.at(-1) !== expectedDocument
        || command.binding.reportSha256 !== binding.reportSha256) {
        response.writeHead(409).end('{"code":"research_binding_required"}')
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        ...approval, packageSha256: command.operation.packageSha256, decision: command.operation.decision,
      }))
    })
    await new Promise<void>(resolve => validationAgent.listen(agent.port, '127.0.0.1', resolve))
    stopAgent = () => new Promise<void>((resolve, reject) => validationAgent.close(error => error ? reject(error) : resolve()))
    expect((await submit()).json()).toEqual(approval)
    expect((await submit()).json()).toEqual(approval)
    expect((await submit({ decision: { ...decision, repairAmountKurus: 3_500_000 } })).statusCode).toBe(409)
    expect((await app.inject({ url: researchPath, headers })).json().package).toMatchObject({ acceptance: 'accepted', decision: approval })
    expect((await app.inject({ url: url + '/' + id, headers })).json().acceptanceStatus).toBe('accepted')
    expect((await pool.query("SELECT 1 FROM audit_events WHERE resource_id=$1 AND action='value_loss_application.accepted'", [id])).rowCount).toBe(1)
    for (const [index, amount] of [reportDecision, manualDecision].entries()) {
      const sha256 = String(6 + index).repeat(64)
      await store.recordPackage({ ...auditActor, actorUserId: writerId }, id, {
        ...packed, sha256, name: `Deger-Kaybi-Arastirma-${sha256.slice(0, 24)}.zip`,
        context: { ...packed.context!, technicalPilot: false, filedBy: writerId },
      })
      expect((await submit({ packageSha256: sha256, decision: amount })).json()).toMatchObject({ status: 'accepted', decision: amount })
      expect((await app.inject({ url: researchPath, headers })).json().package.decision.decision).toEqual(amount)
    }
    await store.recordPackage(auditActor, id, { ...legacyPackage, sha256: '5'.repeat(64), researchStatus: 'partial',
      name: `Deger-Kaybi-Arastirma-Kismi-${'5'.repeat(24)}.zip` })
    expect((await submit()).json()).toEqual({ code: 'research_evidence_incomplete' })
    expect((await app.inject({ url: url + '/' + id, headers })).json().acceptanceStatus).toBe('pending')
  } finally {
    await app.close()
    await stopAgent?.()
    await pool.end()
    await rm(root, { recursive: true, force: true })
  }
}, 90_000)
