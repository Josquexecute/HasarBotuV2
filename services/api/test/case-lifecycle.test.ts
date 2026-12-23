import { access, mkdir, mkdtemp, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Server } from 'node:http'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import {
  AGENTS_ROUTE,
  AUTH_LOGIN_ROUTE,
  CASES_ROUTE,
  IDEMPOTENCY_KEY_HEADER,
  caseLifecycleOperationResponseSchema,
} from '@hasarbotu/contracts'
import {
  assertTestDatabaseUrl,
  closeDatabasePool,
  createDatabasePool,
  runMigrations,
  uuidv7,
  type DatabaseConfig,
} from '@hasarbotu/database'
import { createAgentApiClient, executeFileOperation, nodeFileSystemAdapter, runOnce, type AgentConfig } from '@hasarbotu/file-agent'
import { buildApp, hashPassword } from '../src/index.js'
import { reconcileOfficeFolderInventory, reconcileOfficeMove, releaseInterruptedPlan } from '../src/cases/office-folder-inventory.js'
import { listFolderAlerts } from '../src/cases/folder-alerts.js'
import { runBehindRowLock } from '../test-support/row-lock-race.js'
import { readWorkspaceFolderIdentity } from '../src/cases/source-folder-relocation.js'

// HB-2026-175: HB-2026-171'in fail-closed freshness-gate dispatch kapısı
// (workspace/file_operation/labor_workbook_apply) gerçek bir freshnessGate
// olmadan bu vakayı HER ZAMAN case_not_fresh ile reddeder -- bu, sentetik/
// geçici dosya sistemi kullanan bu E2E testlerin amacı DEĞİL (freshness
// gate'in KENDİSİ zaten ayrı, gerçek testlerle kanıtlı). Deterministik
// "her zaman ready" test çifti kullanılır -- bkz. fixtures dosyasının kendi
// açıklaması.
const ALWAYS_READY_FRESHNESS_GATE_PATH = fileURLToPath(new URL('./fixtures/always-ready-freshness-gate.mjs', import.meta.url))

const TEST_URL = process.env.TEST_DATABASE_URL
const describeDb = TEST_URL === undefined || TEST_URL.length === 0 ? describe.skip : describe
const PASSWORD = 'p21-sentetik-guclu-parola-42'
const ROOT_KEY = 'lifecycle-root'
const BASE_TYPES = [
  'victim_traffic_policy', 'insured_traffic_policy', 'sbm_heavy_damage_result',
  'victim_registration', 'insured_registration', 'victim_driver_license', 'insured_driver_license',
  'accident_report', 'expert_report', 'preliminary_report',
] as const

describeDb('case close/reopen lifecycle (gercek PostgreSQL + sentetik filesystem)', () => {
  let config: DatabaseConfig
  let pool: pg.Pool
  let app: FastifyInstance
  let organizationId: string
  let otherOrganizationId: string
  let adminCookie: string
  let secretaryCookie: string
  let otherCookie: string
  let root: string
  let agentConfig: AgentConfig
  let agentClient: ReturnType<typeof createAgentApiClient>
  let adminUserId: string
  let insurerId: string
  let insurerWithoutAgreementId: string
  let authorizedServiceId: string
  let agreedPrivateServiceId: string

  const injectFetch = (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const response = await app.inject({
      method: (init?.method ?? 'GET') as 'GET' | 'POST',
      url: String(url),
      headers: (init?.headers ?? {}) as Record<string, string>,
      ...(init?.body !== undefined && init.body !== null ? { payload: String(init.body) } : {}),
    })
    return { ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode,
      json: async () => response.json(), headers: { get: () => null } } as unknown as Response
  }) as unknown as typeof fetch

  async function seedUser(orgId: string, email: string, role: 'admin' | 'secretary' | 'expert'): Promise<string> {
    const id = uuidv7()
    await pool.query(
      'INSERT INTO users (id,organization_id,email,display_name,password_hash) VALUES ($1,$2,$3,$4,$5)',
      [id, orgId, email, email, await hashPassword(PASSWORD)],
    )
    await pool.query('INSERT INTO user_roles (user_id,role_id) VALUES ($1,(SELECT id FROM roles WHERE code=$2))', [id, role])
    return id
  }

  async function login(email: string): Promise<string> {
    const response = await app.inject({ method: 'POST', url: AUTH_LOGIN_ROUTE, payload: { email, password: PASSWORD } })
    expect(response.statusCode).toBe(200)
    return String(response.headers['set-cookie']).split(';')[0] as string
  }

  async function seedCase(plate: string, withReadyRequirements: boolean, references: { insurerId?: string; serviceId?: string } = {}, includeValueLoss = true): Promise<{
    caseId: string; officeNumber: string; openPath: string; locationId: string
  }> {
    const response = await app.inject({
      method: 'POST', url: CASES_ROUTE,
      headers: { cookie: adminCookie, [IDEMPOTENCY_KEY_HEADER]: uuidv7() },
      payload: { caseType: 'traffic', plate, workflowStage: 'ready_to_close', lossDate: '2026-07-13', notificationDate: '2026-07-14', ...references },
    })
    expect(response.statusCode).toBe(201)
    const body = response.json() as { case: { id: string; officeCaseNumber: string } }
    const normalized = plate.replaceAll(' ', '')
    const openPath = `2026/Temmuz 2026/${normalized}`
    const locationId = uuidv7()
    await pool.query(
      `INSERT INTO case_locations
       (id,organization_id,case_id,storage_root_key,relative_path,verification_status,source)
       VALUES ($1,$2,$3,$4,$5,'verified','system')`,
      [locationId, organizationId, body.case.id, ROOT_KEY, openPath],
    )
    const absolute = join(root, ...openPath.split('/'))
    for (const directory of ['EVRAK', 'HASAR', 'OLAY YERİ', 'ONARIM', 'DEĞER KAYBI']) {
      await mkdir(join(absolute, directory), { recursive: true })
    }
    await writeFile(join(absolute, 'EVRAK', 'sentetik.txt'), 'sentetik-p21', 'utf8')
    const workspaceId = uuidv7()
    await pool.query("INSERT INTO case_workspace_provisionings(id,organization_id,case_id,storage_root_key,relative_path,status) VALUES($1,$2,$3,$4,$5,'ready')",
      [workspaceId, organizationId, body.case.id, ROOT_KEY, openPath])
    await writeFile(join(absolute, '.hasarbotu-workspace.json'), JSON.stringify({ schemaVersion: 'hasarbotu-workspace/1', workspaceId }))
    if (withReadyRequirements) {
      for (const type of BASE_TYPES) await seedDocument(body.case.id, type, 'ready')
      await seedPhoto(body.case.id, 'ready')
      if (includeValueLoss) await seedApprovedValueLoss(body.case.id)
    }
    return { caseId: body.case.id, officeNumber: body.case.officeCaseNumber, openPath, locationId }
  }

  async function seedDocument(caseId: string, documentType: string, status: 'ready' | 'pending' | 'failed'): Promise<void> {
    const documentId = uuidv7()
    const versionId = uuidv7()
    await pool.query(
      `INSERT INTO documents (id,organization_id,case_id,document_type,status) VALUES ($1,$2,$3,$4,$5)`,
      [documentId, organizationId, caseId, documentType, status],
    )
    const ready = status === 'ready'
    await pool.query(
      `INSERT INTO document_versions
       (id,organization_id,document_id,case_id,version_number,original_file_name,display_name,mime_type,byte_size,
        content_hash,storage_root_key,relative_path,source_type,status,hash_verified,size_verified,verified_at)
       VALUES ($1,$2,$3,$4,1,$5,$5,'application/pdf',10,$6,$7,$8,'imported',$9,$10,$10,$11)`,
      [versionId, organizationId, documentId, caseId, `${documentType}.pdf`, 'a'.repeat(64), ROOT_KEY,
        `2026/Temmuz 2026/METADATA/EVRAK/${caseId}-${documentType}.pdf`, status, ready, ready ? new Date('2026-07-14T10:00:00.000Z') : null],
    )
    await pool.query(
      'UPDATE documents SET current_version_id=$2,current_version_number=1,status=$3 WHERE id=$1',
      [documentId, versionId, status],
    )
  }

  async function seedPhoto(caseId: string, status: 'ready' | 'pending'): Promise<void> {
    const ready = status === 'ready'
    await pool.query(
      `INSERT INTO photos
       (id,organization_id,case_id,original_file_name,display_name,mime_type,byte_size,content_hash,storage_root_key,
        relative_path,source_type,status,hash_verified,size_verified,verified_at)
       VALUES ($1,$2,$3,'onarim.jpg','Onarim','image/jpeg',10,$4,$5,$6,'imported',$7,$8,$8,$9)`,
      [uuidv7(), organizationId, caseId, 'b'.repeat(64), ROOT_KEY,
        `2026/Temmuz 2026/METADATA/ONARIM/${caseId}-onarim.jpg`, status, ready,
        ready ? new Date('2026-07-14T10:00:00.000Z') : null],
    )
  }

  async function seedApprovedValueLoss(caseId: string): Promise<void> {
    const assessmentId = uuidv7()
    const versionId = uuidv7()
    const reportId = uuidv7()
    await pool.query(
      `INSERT INTO traffic_value_loss_assessments
       (id,organization_id,case_id,created_by_user_id)
       VALUES ($1,$2,$3,$4)`,
      [assessmentId, organizationId, caseId, adminUserId],
    )
    await pool.query(
      `INSERT INTO traffic_value_loss_versions
       (id,organization_id,case_id,assessment_id,assessment_version,status,rule_set_id,rule_version,
        effective_from,evaluated_on,input_snapshot,result_snapshot,result_code,human_approval_status,
        approved_by_user_id,approved_at,is_active,created_by_user_id)
       VALUES ($1,$2,$3,$4,1,'approved','traffic-value-loss-market-difference','2026.07.01.1',
               '2026-07-01','2026-07-14','{}'::jsonb,$5::jsonb,'calculable','approved',$6,now(),true,$6)`,
      [versionId, organizationId, caseId, assessmentId, JSON.stringify({
        faultAdjustedValueLossMinor: 245_000,
        canSubmitForApproval: true,
      }), adminUserId],
    )
    await pool.query(
      'UPDATE traffic_value_loss_assessments SET current_version_id=$2 WHERE id=$1',
      [assessmentId, versionId],
    )
    await pool.query(
      `INSERT INTO traffic_value_loss_reports
       (id,organization_id,case_id,assessment_id,assessment_version_id,assessment_version,
        schema_version,template_version,rule_version,content_snapshot,content_hash,pdf_hash,
        pdf_byte_size,generated_by_user_id)
       VALUES ($1,$2,$3,$4,$5,1,'traffic-value-loss-final-report/1.0.0',
               'traffic-value-loss-final-report-tr/1.0.0','2026.07.01.1',$6::jsonb,$7,$8,128,$9)`,
      [reportId, organizationId, caseId, assessmentId, versionId, JSON.stringify({
        schemaVersion: 'traffic-value-loss-final-report/1.0.0',
        templateVersion: 'traffic-value-loss-final-report-tr/1.0.0',
        assessment: { assessmentId, versionId, assessmentVersion: 1 },
        rule: { ruleVersion: '2026.07.01.1' },
        caseReference: { caseId, caseType: 'traffic' },
      }), 'c'.repeat(64), 'd'.repeat(64), adminUserId],
    )
  }

  async function planClose(caseId: string, body: Record<string, unknown>, cookie = adminCookie, key = uuidv7()) {
    return app.inject({ method: 'POST', url: `/api/v1/cases/${caseId}/lifecycle/close/plan`,
      headers: { cookie, [IDEMPOTENCY_KEY_HEADER]: key }, payload: body })
  }
  async function planReopen(caseId: string, body: Record<string, unknown>, key = uuidv7()) {
    return app.inject({ method: 'POST', url: `/api/v1/cases/${caseId}/lifecycle/reopen/plan`,
      headers: { cookie: adminCookie, [IDEMPOTENCY_KEY_HEADER]: key }, payload: body })
  }
  async function approve(caseId: string, operation: { id: string; operationType: 'close' | 'reopen'; version: number }, key = uuidv7()) {
    return app.inject({ method: 'POST',
      url: `/api/v1/cases/${caseId}/lifecycle/${operation.operationType}/${operation.id}/approve`,
      headers: { cookie: adminCookie, [IDEMPOTENCY_KEY_HEADER]: key }, payload: { approved: true, expectedVersion: operation.version } })
  }

  it('blocks incomplete Kasko close and records only an explicit administrator exception', async () => {
    const { caseId } = await seedCase('34 KSK 112', false)
    await pool.query("UPDATE cases SET case_type='casco' WHERE id=$1", [caseId])
    await seedUser(organizationId, 'p21-kasko-expert@test.local', 'expert')
    const expert = await login('p21-kasko-expert@test.local')
    const versions = { expectedCaseVersion: 1, expectedLocationVersion: 1 }
    const normal = await planClose(caseId, { ...versions, closeMode: 'normal' })
    expect(normal.statusCode).toBe(201)
    expect(normal.json().operation).toMatchObject({ status: 'blocked', blockers: ['requirements_incomplete'], canApprove: false })
    const reason = 'Sentetik yönetici istisnası, eksik kontroller ayrıca izlenecek'
    const exception = { ...versions, closeMode: 'with_missing_requirements', reason }
    expect((await planClose(caseId, exception)).statusCode).toBe(403)
    expect((await planClose(caseId, { ...exception, kaskoExceptionConfirmed: true }, expert)).statusCode).toBe(403)
    const plan = await planClose(caseId, { ...exception, kaskoExceptionConfirmed: true })
    expect(plan.statusCode).toBe(201)
    expect(plan.json().operation).toMatchObject({ status: 'approval_required', warnings: ['closing_with_missing_requirements'] })
    const operation = plan.json().operation
    const expertApprove = await app.inject({ method: 'POST', url: `/api/v1/cases/${caseId}/lifecycle/close/${operation.id}/approve`,
      headers: { cookie: expert, [IDEMPOTENCY_KEY_HEADER]: uuidv7() }, payload: { approved: true, expectedVersion: operation.version } })
    expect(expertApprove.statusCode).toBe(403)
    expect((await approve(caseId, operation)).statusCode).toBe(202)
    const events = (await pool.query("SELECT action,actor_user_id,details FROM audit_events WHERE resource_id=$1 AND action LIKE 'case_lifecycle.kasko_exception%' ORDER BY occurred_at", [operation.id])).rows
    expect(events).toMatchObject([{ action: 'case_lifecycle.kasko_exception_planned', actor_user_id: adminUserId, details: { reason } },
      { action: 'case_lifecycle.kasko_exception_approved', actor_user_id: adminUserId, details: { reason } }])
    expect((await runOnce(agentClient, agentConfig)).kind).toBe('reported')
    expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1', [caseId])).rows[0]).toEqual({ lifecycle_status: 'closed' })
  })

  beforeAll(async () => {
    config = assertTestDatabaseUrl(TEST_URL as string)
    pool = createDatabasePool({ config })
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
    await runMigrations({ databaseUrl: config.url, quiet: true })
    organizationId = uuidv7()
    otherOrganizationId = uuidv7()
    await pool.query('INSERT INTO organizations (id,code,name) VALUES ($1,$2,$3),($4,$5,$6)', [
      organizationId, 'p21-main', 'P21 Main', otherOrganizationId, 'p21-other', 'P21 Other',
    ])
    adminUserId = await seedUser(organizationId, 'p21-admin@test.local', 'admin')
    await seedUser(organizationId, 'p21-secretary@test.local', 'secretary')
    await seedUser(otherOrganizationId, 'p21-other@test.local', 'admin')
    insurerId = uuidv7(); insurerWithoutAgreementId = uuidv7(); authorizedServiceId = uuidv7(); agreedPrivateServiceId = uuidv7()
    await pool.query(
      `INSERT INTO insurers (id,organization_id,name) VALUES
       ($1,$3,'Anlaşmalı Sigorta'),($2,$3,'Anlaşması Belirsiz Sigorta')`,
      [insurerId, insurerWithoutAgreementId, organizationId],
    )
    await pool.query(
      `INSERT INTO service_centers (id,organization_id,name,center_type,service_type) VALUES
       ($1,$3,'Yetkili Servis','yetkili','authorized'),($2,$3,'Özel Servis','ozel','private')`,
      [authorizedServiceId, agreedPrivateServiceId, organizationId],
    )
    await pool.query(
      `INSERT INTO insurer_service_agreements
       (id,organization_id,insurer_id,service_center_id,agreement_status,effective_from,effective_to,supported_operations,
        source_reference,human_approved,approved_by_user_id,approved_at)
       VALUES ($1,$2,$3,$4,'active','2026-01-01','2026-12-31',ARRAY['closure_documents'],'sentetik-lifecycle',true,$5,now())`,
      [uuidv7(), organizationId, insurerId, agreedPrivateServiceId, adminUserId],
    )
    await pool.query('INSERT INTO storage_roots (id,organization_id,root_key,label) VALUES ($1,$2,$3,$4)',
      [uuidv7(), organizationId, ROOT_KEY, 'Sentetik Lifecycle'])
    app = buildApp({ loggerEnabled: false, auth: { pool, cookieSecure: false, loginRateLimit: { limit: 1000, windowMs: 60_000 } } })
    adminCookie = await login('p21-admin@test.local')
    secretaryCookie = await login('p21-secretary@test.local')
    otherCookie = await login('p21-other@test.local')
    const registered = await app.inject({ method: 'POST', url: AGENTS_ROUTE, headers: { cookie: adminCookie }, payload: { name: 'Paket 21 Sentetik Agent' } })
    expect(registered.statusCode).toBe(201)
    const agent = registered.json() as { agent: { id: string }; secret: string }
    root = await mkdtemp(join(tmpdir(), 'hb-p21-lifecycle-'))
    agentConfig = {
      apiBaseUrl: '',
      agentId: agent.agent.id,
      agentSecret: agent.secret,
      roots: { [ROOT_KEY]: root },
      leaseSeconds: 120,
      pollIntervalMs: 1000,
      freshnessGate: {
        toolPath: ALWAYS_READY_FRESHNESS_GATE_PATH,
        pcloudLocalDatabasePath: 'unused-in-always-ready-stub.db',
        topLevelFolderName: 'unused',
        attestationStoreDirectory: 'unused-store',
      },
    }
    agentClient = createAgentApiClient({ baseUrl: '', agentId: agent.agent.id, secret: agent.secret, fetchImpl: injectFetch })
  }, 60_000)

  afterAll(async () => {
    if (app !== undefined) await app.close()
    if (pool !== undefined) await closeDatabasePool(pool)
    if (root !== undefined) await rm(root, { recursive: true, force: true })
  })

  it('previews, replays and closes with missing requirements through the private field gateway only after explicit approval', async () => {
    const moduleUrl = new URL('../../../scripts/field-portal-server.mjs', import.meta.url).href
    const { createFieldPortal } = await import(moduleUrl) as { createFieldPortal(options: { directory: string; upstream: string; publicOrigin: string; allowTailnetApi: boolean }): Server }
    const upstream = await app.listen({ port: 0, host: '127.0.0.1' })
    const gateway = createFieldPortal({ directory: root, upstream, publicOrigin: 'http://127.0.0.1:0', allowTailnetApi: true })
    await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve))
    const address = gateway.address()
    if (address === null || typeof address === 'string') throw new Error('Gateway did not start')
    const seeded = await seedCase('27 TST 28', false)
    const reason = 'Eksik belgeler daha sonra tamamlanacak.'
    const path = `/api/v1/cases/${seeded.caseId}/lifecycle/close/plan`
    const payload = { expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'with_missing_requirements', reason }
    async function command(url: string, body: unknown, key = uuidv7()) {
      const response = await fetch(`http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}${url}`, { method: 'POST', headers: { cookie: adminCookie, 'tailscale-user-login': 'synthetic-tailnet@example.test', [IDEMPOTENCY_KEY_HEADER]: key, 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: response.status, body: await response.json() as unknown }
    }
    try {
      const key = uuidv7()
      const response = await command(path, payload, key)
      expect(response.status, JSON.stringify(response.body)).toBe(201)
      const operation = caseLifecycleOperationResponseSchema.parse(response.body).operation
      expect(operation).toMatchObject({ status: 'approval_required', closeMode: 'with_missing_requirements', reason, blockers: [], canApprove: true })
      expect(await command(path, payload, key)).toEqual(response)
      expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1', [seeded.caseId])).rows[0].lifecycle_status).toBe('open')
      await expect(access(join(root, ...seeded.openPath.split('/'), 'EVRAK/sentetik.txt'))).resolves.toBeUndefined()
      const approved = await command(`/api/v1/cases/${seeded.caseId}/lifecycle/close/${operation.id}/approve`, { approved: true, expectedVersion: operation.version })
      expect(approved.status, JSON.stringify(approved.body)).toBe(202)
      expect(await runOnce(agentClient, agentConfig)).toMatchObject({ kind: 'reported', reported: { status: 'succeeded' } })
      expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1', [seeded.caseId])).rows[0]).toMatchObject({ lifecycle_status: 'closed' })
      expect((await pool.query('SELECT status,user_reason FROM case_lifecycle_operations WHERE id=$1', [operation.id])).rows[0]).toMatchObject({ status: 'closed', user_reason: reason })
      await expect(access(join(root, ...operation.destination.relativePath.split('/'), 'EVRAK/sentetik.txt'))).resolves.toBeUndefined()
      await expect(access(join(root, ...seeded.openPath.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally { await new Promise<void>((resolve, reject) => gateway.close(error => error ? reject(error) : resolve())) }
  }, 20_000)

  it('normally closes with no value loss calculation or report, while retaining explicit approval and verified folder movement', async () => {
    const seeded = await seedCase('27 TST 29', true, {}, false)
    const response = await planClose(seeded.caseId, { expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal' })
    expect(response.statusCode, response.payload).toBe(201)
    const planned = caseLifecycleOperationResponseSchema.parse(response.json()).operation
    expect(planned).toMatchObject({ status: 'approval_required', blockers: [], canApprove: true })
    expect(planned.requirementSummary.requirements.some(item => item.canonicalType === 'traffic_value_loss')).toBe(false)
    expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1', [seeded.caseId])).rows[0].lifecycle_status).toBe('open')
    await expect(access(join(root, ...seeded.openPath.split('/'), 'EVRAK/sentetik.txt'))).resolves.toBeUndefined()
    expect((await approve(seeded.caseId, planned)).statusCode).toBe(202)
    expect(await runOnce(agentClient, agentConfig)).toMatchObject({ kind: 'reported', reported: { status: 'succeeded' } })
    expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1', [seeded.caseId])).rows[0].lifecycle_status).toBe('closed')
    await expect(access(join(root, ...planned.destination.relativePath.split('/'), 'EVRAK/sentetik.txt'))).resolves.toBeUndefined()
  })

  it('closes a verified imported office folder without inventing a notification date and moves files only after approval',async () => {
    const seeded = await seedCase('27 TST 25',false)
    const imported = '2026 OFİS/Ekim 2026/27TST25'
    await mkdir(join(root,'2026 OFİS/Ekim 2026'),{ recursive: true })
    await rename(join(root,...seeded.openPath.split('/')),join(root,...imported.split('/')))
    await pool.query('UPDATE cases SET notification_date=NULL WHERE id=$1',[seeded.caseId])
    await pool.query("UPDATE case_locations SET relative_path=$2,source='imported' WHERE case_id=$1",[seeded.caseId,imported])
    const response = await planClose(seeded.caseId,{ expectedCaseVersion: 1,expectedLocationVersion: 1,closeMode: 'with_missing_requirements',reason: 'Sentetik eksik evraklı kapanış' })
    expect(response.statusCode,response.payload).toBe(201)
    const plan = caseLifecycleOperationResponseSchema.parse(response.json()).operation
    expect(plan).toMatchObject({ status: 'approval_required',source: { relativePath: imported },destination: { relativePath: '2026 OFİS/Ekim 2026/KAPALI DOSYALAR/27TST25' },blockers: [] })
    expect((await pool.query('SELECT lifecycle_status,notification_date FROM cases WHERE id=$1',[seeded.caseId])).rows[0]).toMatchObject({ lifecycle_status: 'open',notification_date: null })
    await expect(access(join(root,...imported.split('/'),'EVRAK/sentetik.txt'))).resolves.toBeUndefined()
    await expect(access(join(root,...plan.destination.relativePath.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await approve(seeded.caseId,plan)).statusCode).toBe(202)
    expect((await runOnce(agentClient,agentConfig)).kind).toBe('reported')
    expect((await pool.query('SELECT lifecycle_status,notification_date,version FROM cases WHERE id=$1',[seeded.caseId])).rows[0]).toMatchObject({ lifecycle_status: 'closed',notification_date: null,version: 2 })
    expect((await pool.query('SELECT relative_path FROM case_locations WHERE case_id=$1',[seeded.caseId])).rows[0].relative_path).toBe(plan.destination.relativePath)
    await expect(access(join(root,...plan.destination.relativePath.split('/'),'EVRAK/sentetik.txt'))).resolves.toBeUndefined()
    await expect(access(join(root,...imported.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rechecks a replacement cloud ID at the verified close destination without demanding pre-close historical files', async () => {
    const { caseId, openPath } = await seedCase('34 HST 99', false)
    const fileId = uuidv7()
    await pool.query(`INSERT INTO tracked_files(id,organization_id,case_id,storage_root_key,relative_path,current_hash,revision,available)
      VALUES($1,$2,$3,$4,$5,$6,1,false)`, [fileId, organizationId, caseId, ROOT_KEY, openPath+'/history.pdf', 'a'.repeat(64)])
    await pool.query(`INSERT INTO document_observations(id,file_id,revision,content_hash,byte_size,file_name)
      VALUES($1,$2,1,$3,10,'history.pdf')`, [uuidv7(), fileId, 'a'.repeat(64)])
    const missing = uuidv7()
    await pool.query(`INSERT INTO audit_events(id,organization_id,actor_user_id,request_id,action,resource_type,resource_id,details)
      VALUES($1,$2,$3,'history-test','tracking.document_missing','case',$4,'{"fileName":"history.pdf"}')`,
    [missing, organizationId, adminUserId, caseId])
    const op = caseLifecycleOperationResponseSchema.parse((await planClose(caseId, { expectedCaseVersion: 1,
      expectedLocationVersion: 1, closeMode: 'with_missing_requirements', reason: 'Sentetik kapanış ve eksik evrak kontrolü' })).json()).operation
    expect((await approve(caseId, op)).statusCode).toBe(202)
    expect(await runOnce(agentClient,agentConfig)).toMatchObject({ kind: 'reported',reported: { status: 'succeeded' } })
    const dest = op.destination.relativePath
    await pool.query("UPDATE case_locations SET verification_status='verified' WHERE case_id=$1", [caseId])
    const live = uuidv7()
    await pool.query(`INSERT INTO tracked_files(id,organization_id,case_id,storage_root_key,relative_path,current_hash,revision)
      VALUES($1,$2,$3,$4,$5,$6,1)`, [live, organizationId, caseId, ROOT_KEY, dest+'/live.pdf', 'b'.repeat(64)])
    await pool.query(`INSERT INTO document_observations(id,file_id,revision,content_hash,byte_size,file_name)
      VALUES($1,$2,1,$3,10,'live.pdf')`, [uuidv7(), live, 'b'.repeat(64)])
    const recorded = async (target: string) => (await readWorkspaceFolderIdentity(pool,organizationId,caseId,ROOT_KEY,dest,false,undefined,target)).files.map(f=>f.relativePath)
    expect(await recorded(dest)).toContain('live.pdf')
    expect(await recorded(dest)).not.toContain('history.pdf')
    expect(await recorded(openPath)).toContain('history.pdf')
    await pool.query("UPDATE tracked_files SET available=false WHERE id=$1",[live])
    await pool.query(`INSERT INTO audit_events(id,organization_id,actor_user_id,request_id,action,resource_type,resource_id,details)
      VALUES($1,$2,$3,'after-close','tracking.document_missing','case',$4,'{"fileName":"live.pdf"}')`,
    [uuidv7(), organizationId, adminUserId, caseId])
    expect(await recorded(dest)).toContain('live.pdf')
  })

  it('closes an already physically archived import only after approval, then really moves it back on reopen',async () => {
    const seeded = await seedCase('27 TST 27',false)
    const archived = '2026 OFİS/Ekim 2026/KAPALI DOSYALAR/27TST27'
    await mkdir(join(root,'2026 OFİS/Ekim 2026/KAPALI DOSYALAR'),{ recursive: true })
    await rename(join(root,...seeded.openPath.split('/')),join(root,...archived.split('/')))
    await pool.query('UPDATE cases SET notification_date=NULL WHERE id=$1',[seeded.caseId])
    await pool.query("UPDATE case_locations SET relative_path=$2,source='imported' WHERE case_id=$1",[seeded.caseId,archived])
    const response = await planClose(seeded.caseId,{ expectedCaseVersion: 1,expectedLocationVersion: 1,closeMode: 'with_missing_requirements',reason: 'Sentetik elle arşivlenen dosya' })
    expect(response.statusCode,response.payload).toBe(201)
    const plan = caseLifecycleOperationResponseSchema.parse(response.json()).operation
    expect(plan.source).toEqual(plan.destination)
    expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1',[seeded.caseId])).rows[0].lifecycle_status).toBe('open')
    expect((await approve(seeded.caseId,plan)).statusCode).toBe(202)
    expect(await runOnce(agentClient,agentConfig)).toMatchObject({ kind: 'reported',reported: { status: 'succeeded' } })
    expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1',[seeded.caseId])).rows[0].lifecycle_status).toBe('closed')
    await expect(access(join(root,...archived.split('/'),'EVRAK/sentetik.txt'))).resolves.toBeUndefined()
    const reopenResponse = await planReopen(seeded.caseId,{ expectedCaseVersion: 2,expectedLocationVersion: 2,reason: 'Sentetik tekrar inceleme',targetWorkflowStage: 'reporting' })
    expect(reopenResponse.statusCode,reopenResponse.payload).toBe(201)
    const reopen = caseLifecycleOperationResponseSchema.parse(reopenResponse.json()).operation
    expect(reopen.destination.relativePath).toBe('2026 OFİS/Ekim 2026/27TST27')
    expect((await approve(seeded.caseId,reopen)).statusCode).toBe(202)
    expect(await runOnce(agentClient,agentConfig)).toMatchObject({ kind: 'reported',reported: { status: 'succeeded' } })
    await expect(access(join(root,...archived.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(join(root,...reopen.destination.relativePath.split('/'),'EVRAK/sentetik.txt'))).resolves.toBeUndefined()
  })

  it('retains verification and date gates for unverified imports and ordinary workspaces',async () => {
    const seeded = await seedCase('27 TST 26',false)
    await pool.query('UPDATE cases SET notification_date=NULL WHERE id=$1',[seeded.caseId])
    const payload = { expectedCaseVersion: 1,expectedLocationVersion: 1,closeMode: 'with_missing_requirements',reason: 'Sentetik gerekçe' }
    expect((await planClose(seeded.caseId,payload)).statusCode).toBe(409)
    await pool.query("UPDATE case_locations SET source='imported',verification_status='pending',relative_path='2026 OFİS/Ekim 2026/27TST26' WHERE case_id=$1",[seeded.caseId])
    expect((await planClose(seeded.caseId,payload)).statusCode).toBe(409)
    expect((await pool.query('SELECT count(*)::int AS n FROM case_lifecycle_operations WHERE case_id=$1',[seeded.caseId])).rows[0].n).toBe(0)
  })

  it('normal close ve reopen ayni case/ofis numarasini koruyarak gercek Agent move ile tamamlanir', async () => {
    const seeded = await seedCase('34 PAK 021', true)
    const approvedRows = await pool.query(
      `SELECT assessment_id FROM traffic_value_loss_versions
       WHERE organization_id=$1 AND case_id=$2 AND status='approved' AND is_active=true`,
      [organizationId, seeded.caseId],
    )
    const assessmentId = String((approvedRows.rows[0] as { assessment_id: string }).assessment_id)
    const draftId = uuidv7()
    await pool.query(
      `INSERT INTO traffic_value_loss_versions
       (id,organization_id,case_id,assessment_id,assessment_version,status,rule_set_id,rule_version,
        effective_from,evaluated_on,input_snapshot,result_snapshot,result_code,created_by_user_id)
       VALUES ($1,$2,$3,$4,2,'draft','traffic-value-loss-market-difference','2026.07.01.1',
               '2026-07-01','2026-07-15','{}'::jsonb,$5::jsonb,'calculable',$6)`,
      [draftId, organizationId, seeded.caseId, assessmentId, JSON.stringify({
        faultAdjustedValueLossMinor: 999_999,
        canSubmitForApproval: true,
      }), adminUserId],
    )
    await pool.query(
      'UPDATE traffic_value_loss_assessments SET current_version_id=$1 WHERE id=$2',
      [draftId, assessmentId],
    )
    const closeKey = uuidv7()
    const plannedResponse = await planClose(seeded.caseId, { expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal' }, adminCookie, closeKey)
    expect(plannedResponse.statusCode).toBe(201)
    const planned = caseLifecycleOperationResponseSchema.parse(plannedResponse.json()).operation
    expect(planned).toMatchObject({ operationType: 'close', status: 'approval_required', blockers: [],
      destination: { relativePath: `2026/Temmuz 2026/KAPALI TEMMUZ 2026/${seeded.openPath.split('/').at(-1)}` } })
    expect(planned.requirementSummary.missingCount).toBe(0)
    expect(planned.requirementSummary.valueLossSummary).toMatchObject({
      status: 'present',
      amountMinor: 245_000,
      assessmentVersion: 1,
    })
    expect(planned.requirementSummary.valueLossSummary?.reportId).not.toBeNull()
    await expect(access(join(root, ...planned.destination.relativePath.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
    const replay = await planClose(seeded.caseId, { expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal' }, adminCookie, closeKey)
    expect(replay.json()).toEqual(plannedResponse.json())

    const approveKey = uuidv7()
    const approvedResponse = await approve(seeded.caseId, planned, approveKey)
    expect(approvedResponse.statusCode).toBe(202)
    const approved = caseLifecycleOperationResponseSchema.parse(approvedResponse.json()).operation
    expect(approved).toMatchObject({ status: 'queued', linkedFileOperation: { status: 'queued' } })
    expect((await approve(seeded.caseId, planned, approveKey)).json()).toEqual(approvedResponse.json())
    expect((await runOnce(agentClient, agentConfig)).kind).toBe('reported')
    const closed = await pool.query('SELECT lifecycle_status,workflow_stage,version,office_number FROM cases WHERE id=$1', [seeded.caseId])
    expect(closed.rows[0]).toMatchObject({ lifecycle_status: 'closed', workflow_stage: 'closed', version: 2, office_number: seeded.officeNumber })
    const closedLocation = await pool.query('SELECT relative_path,version FROM case_locations WHERE case_id=$1', [seeded.caseId])
    expect(closedLocation.rows[0]).toMatchObject({ relative_path: planned.destination.relativePath, version: 2 })
    await expect(access(join(root, ...seeded.openPath.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })

    const reopenResponse = await planReopen(seeded.caseId, {
      expectedCaseVersion: 2, expectedLocationVersion: 2, reason: 'Ek inceleme gerekli', targetWorkflowStage: 'reporting',
    })
    expect(reopenResponse.statusCode).toBe(201)
    const reopenPlan = caseLifecycleOperationResponseSchema.parse(reopenResponse.json()).operation
    expect(reopenPlan.destination.relativePath).toBe(seeded.openPath)
    expect((await approve(seeded.caseId, reopenPlan)).statusCode).toBe(202)
    expect((await runOnce(agentClient, agentConfig)).kind).toBe('reported')
    const reopened = await pool.query('SELECT lifecycle_status,workflow_stage,version,office_number FROM cases WHERE id=$1', [seeded.caseId])
    expect(reopened.rows[0]).toMatchObject({ lifecycle_status: 'open', workflow_stage: 'under_repair', version: 3, office_number: seeded.officeNumber })
    expect((await pool.query('SELECT count(*)::int AS n FROM case_lifecycle_history WHERE case_id=$1', [seeded.caseId])).rows[0]).toEqual({ n: 2 })
    const closeSnapshot = await pool.query(
      `SELECT requirement_snapshot->'valueLossSummary' AS value_loss
       FROM case_lifecycle_history
       WHERE case_id=$1 AND operation_type='close'`,
      [seeded.caseId],
    )
    expect(closeSnapshot.rows[0].value_loss).toMatchObject({
      status: 'present',
      amountMinor: 245_000,
      assessmentVersion: 1,
    })
    const actions = await pool.query("SELECT action FROM audit_events WHERE resource_id IN (SELECT id::text FROM case_lifecycle_operations WHERE case_id=$1)", [seeded.caseId])
    expect((actions.rows as { action: string }[]).map((row) => row.action)).toEqual(expect.arrayContaining([
      'case_lifecycle.close_planned', 'case_lifecycle.close_approved', 'case_lifecycle.closed',
      'case_lifecycle.reopen_planned', 'case_lifecycle.reopen_approved', 'case_lifecycle.reopened',
    ]))
  }, 60_000)

  it('normal close eksikleri blocker yapar; eksiklerle close gerekce ve pending/failed snapshot ister', async () => {
    const seeded = await seedCase('34 EKS 021', false)
    await seedDocument(seeded.caseId, 'expert_report', 'pending')
    await seedDocument(seeded.caseId, 'preliminary_report', 'failed')
    await seedPhoto(seeded.caseId, 'pending')
    const normal = await planClose(seeded.caseId, { expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal' })
    expect(normal.statusCode).toBe(201)
    const blocked = caseLifecycleOperationResponseSchema.parse(normal.json()).operation
    expect(blocked.status).toBe('blocked')
    expect(blocked.requirementSummary.controlRequiredCount).toBeGreaterThanOrEqual(3)
    expect(blocked.requirementSummary.valueLossSummary?.status).toBe('control_required')
    expect(blocked.requirementSummary.requirements.filter((item) => ['pending', 'failed'].includes(item.relatedMetadataStatuses[0]?.status ?? '')).every((item) => item.status === 'control_required')).toBe(true)
    expect((await approve(seeded.caseId, blocked)).statusCode).toBe(409)
    expect((await planClose(seeded.caseId, { expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'with_missing_requirements' })).statusCode).toBe(400)
    const withMissing = await planClose(seeded.caseId, {
      expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'with_missing_requirements', reason: 'Belgeler daha sonra kontrol edilecek',
    })
    expect(withMissing.statusCode).toBe(201)
    const plan = caseLifecycleOperationResponseSchema.parse(withMissing.json()).operation
    expect(plan).toMatchObject({ status: 'approval_required', warnings: ['closing_with_missing_requirements'] })
    expect((await approve(seeded.caseId, plan)).statusCode).toBe(202)
    expect((await runOnce(agentClient, agentConfig)).kind).toBe('reported')
    expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1', [seeded.caseId])).rows[0]).toEqual({ lifecycle_status: 'closed' })
    const audit = await pool.query("SELECT details FROM audit_events WHERE action='case_lifecycle.close_with_missing_requirements' AND resource_id=$1", [plan.id])
    expect(audit.rowCount).toBe(1)
  }, 60_000)

  it('requires invoice and agreement review for a manually named service before normal closure', async () => {
    const seeded = await seedCase('34 MAN 026', true)
    const edited = await app.inject({ method: 'PATCH', url: `${CASES_ROUTE}/${seeded.caseId}`, headers: { cookie: adminCookie },
      payload: { expectedVersion: 1, serviceDetails: { name: 'Manual Repair', phone: '0212 555 01 01' } } })
    expect(edited.statusCode, edited.payload).toBe(200)
    expect(edited.json().case.serviceId).toEqual(expect.any(String))
    expect(edited.json().case.serviceProfile.agreement.requiresHumanReview).toBe(true)
    const result = await planClose(seeded.caseId, { expectedCaseVersion: 2, expectedLocationVersion: 1, closeMode: 'normal' })
    expect(result.statusCode, result.payload).toBe(201)
    const plan = caseLifecycleOperationResponseSchema.parse(result.json()).operation
    expect(plan).toMatchObject({ status: 'blocked', canApprove: false, blockers: ['requirements_incomplete'] })
    expect(plan.requirementSummary.requirements.find(item => item.requirementCode === 'closure.invoice')?.status).toBe('missing')
    expect(plan.requirementSummary.requirements.find(item => item.requirementCode === 'closure.delivery_release_assignment')?.status).toBe('control_required')
    expect(plan.requirementSummary.requirements.find(item => item.requirementCode === 'closure.commitment')?.status).toBe('control_required')
    expect((await approve(seeded.caseId, plan)).statusCode).toBe(409)
    expect((await pool.query('SELECT 1 FROM jobs WHERE payload->>\'caseId\'=$1', [seeded.caseId])).rowCount).toBe(0)
  })

  it.each(['approval', 'finalization'] as const)('rechecks normal-close evidence at %s after a document revision becomes pending', async phase => {
    const seeded = await seedCase(phase === 'approval' ? '34 EVD 101' : '34 EVD 102', true)
    const plannedResponse = await planClose(seeded.caseId, { expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal' })
    expect(plannedResponse.statusCode, plannedResponse.payload).toBe(201)
    const planned = caseLifecycleOperationResponseSchema.parse(plannedResponse.json()).operation
    expect(planned.status).toBe('approval_required')
    if (phase === 'finalization') expect((await approve(seeded.caseId, planned)).statusCode).toBe(202)
    const moveJob = phase === 'finalization' ? await agentClient.claim() : undefined
    const document = (await pool.query("SELECT id,version FROM documents WHERE case_id=$1 AND document_type='expert_report'", [seeded.caseId])).rows[0]
    const revision = await app.inject({ method: 'POST', url: `${CASES_ROUTE}/${seeded.caseId}/documents`, headers: { cookie: adminCookie, [IDEMPOTENCY_KEY_HEADER]: uuidv7() },
      payload: { documentId: document.id, expectedVersion: document.version, documentType: 'expert_report', sourceType: 'manual', originalFileName: 'revision.pdf', mimeType: 'application/pdf',
        byteSize: 128, contentHash: 'c'.repeat(64), storageRootKey: ROOT_KEY, relativePath: `${seeded.openPath}/EVRAK/revision.pdf` } })
    expect(revision.statusCode, revision.payload).toBe(201)
    expect(revision.json().version.status).toBe('pending')
    // Registration changes the document aggregate; the case optimistic version stays unchanged.
    expect((await pool.query('SELECT version FROM cases WHERE id=$1', [seeded.caseId])).rows[0].version).toBe(1)
    if (phase === 'approval') {
      const approved = await approve(seeded.caseId, planned)
      expect(approved.statusCode, approved.payload).toBe(409)
      expect(approved.json().error.code).toBe('lifecycle_stale')
      expect((await pool.query('SELECT 1 FROM case_file_operations WHERE case_id=$1', [seeded.caseId])).rowCount).toBe(0)
    } else {
      // Run the move job directly, leaving the new document verification job pending.
      const job = moveJob
      expect(['rename_case_workspace', 'move_case_workspace']).toContain(job?.type)
      if (!job || job.payload.kind !== 'file_operation') throw new Error('Expected lifecycle move job')
      const result = await executeFileOperation(agentConfig.roots, job.payload)
      expect(result.outcome).toBe('verified')
      await agentClient.reportResult(job.id, result)
    }
    const operation = (await app.inject({ url: `/api/v1/cases/${seeded.caseId}/lifecycle-operations/${planned.id}`, headers: { cookie: adminCookie } })).json().operation
    expect(operation).toMatchObject(phase === 'approval' ? { status: 'stale', failureReasonCode: 'requirements_changed' }
      : { status: 'manual_recovery_required', failureReasonCode: 'requirements_changed_after_move' })
    expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1', [seeded.caseId])).rows[0].lifecycle_status).toBe('open')
    expect((await runOnce(agentClient, agentConfig)).kind).toBe('reported')
  }, 60_000)

  it.each(['normal', 'recovered', 'rejected_destination', 'unavailable_source', 'received'] as const)(
    'keeps tracked evidence scoped to the verified move during %s finalization', async mode => {
      const seeded = await seedCase(`34 TRK ${301 + ['normal', 'recovered', 'rejected_destination', 'unavailable_source', 'received'].indexOf(mode)}`, true)
      const baseTypes = BASE_TYPES.filter(type => type !== 'expert_report' && type !== 'preliminary_report')
      // The office tracking workflow, rather than registered metadata, supplies the base requirements.
      await pool.query(`UPDATE document_versions SET status='missing',hash_verified=false,size_verified=false,verified_at=now()
        WHERE case_id=$1 AND document_id IN (SELECT id FROM documents WHERE case_id=$1 AND document_type=ANY($2::text[]))`, [seeded.caseId, baseTypes])
      const observed: { id: string; type: string; hash: string; fileName: string }[] = []
      for (const type of baseTypes) {
        const id = uuidv7(), bytes = Buffer.from(`Synthetic tracked evidence: ${type}`), hash = createHash('sha256').update(bytes).digest('hex'), fileName = `${type}.pdf`
        await writeFile(join(root, seeded.openPath, 'EVRAK', fileName), bytes)
        await pool.query(`INSERT INTO tracked_files(id,organization_id,case_id,storage_root_key,relative_path,current_hash,revision)
          VALUES($1,$2,$3,$4,$5,$6,1)`, [id, organizationId, seeded.caseId, ROOT_KEY, `${seeded.openPath}/EVRAK/${fileName}`, hash])
        await pool.query(`INSERT INTO document_observations(id,file_id,revision,content_hash,byte_size,file_name,document_type,status,reviewed_by,reviewed_at)
          VALUES($1,$2,1,$3,$4,$5,$6,$7,$8,CASE WHEN $8::uuid IS NOT NULL THEN now() END)`, [uuidv7(), id, hash, bytes.length, fileName, type, mode === 'received' ? 'pending' : 'approved', mode === 'received' ? null : adminUserId])
        observed.push({ id, type, hash, fileName })
      }
      const closeInput = { expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal' as const }
      expect((await planClose(seeded.caseId, closeInput, secretaryCookie)).statusCode).toBe(403)
      const plannedResponse = await planClose(seeded.caseId, closeInput)
      expect(plannedResponse.statusCode, plannedResponse.payload).toBe(201)
      const planned = caseLifecycleOperationResponseSchema.parse(plannedResponse.json()).operation
      expect(planned).toMatchObject({ status: 'approval_required', requirementSummary: { missingCount: 0, controlRequiredCount: 0 } })
      expect((await approve(seeded.caseId, planned)).statusCode).toBe(202)
      let job = await agentClient.claim()
      if (!job || job.payload.kind !== 'file_operation') throw new Error('Expected lifecycle move job')
      let result = await executeFileOperation(agentConfig.roots, job.payload)
      expect(result).toMatchObject({ outcome: 'verified' })
      if (mode !== 'normal') {
        // Discovery published the exact verified destination before the lost result was replayed.
        await pool.query("UPDATE case_locations SET relative_path=$2,version=2,verification_status='verified' WHERE case_id=$1", [seeded.caseId, planned.destination.relativePath])
        if (mode === 'rejected_destination') {
          const original = observed[0]!, id = uuidv7()
          await pool.query(`INSERT INTO tracked_files(id,organization_id,case_id,storage_root_key,relative_path,current_hash,revision)
            VALUES($1,$2,$3,$4,$5,$6,1)`, [id, organizationId, seeded.caseId, ROOT_KEY, `${planned.destination.relativePath}/EVRAK/${original.fileName}`, original.hash])
          await pool.query(`INSERT INTO document_observations(id,file_id,revision,content_hash,byte_size,file_name,document_type,status)
            VALUES($1,$2,1,$3,1,$4,$5,'rejected')`, [uuidv7(), id, original.hash, original.fileName, original.type])
        } else if (mode === 'unavailable_source') {
          await pool.query('UPDATE tracked_files SET available=false WHERE id=$1', [observed[0]!.id])
        }
        await pool.query("UPDATE jobs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [job.id])
        job = await agentClient.claim()
        if (!job || job.payload.kind !== 'file_operation') throw new Error('Expected recovered lifecycle move job')
        result = await executeFileOperation(agentConfig.roots, job.payload)
        expect(result).toMatchObject({ outcome: 'verified', fileOperation: { safeOutcomeCode: 'recovered_after_rename' } })
      }
      expect(await agentClient.reportResult(job.id, result)).toMatchObject({ status: 'succeeded' })
      const state = (await app.inject({ url: `/api/v1/cases/${seeded.caseId}/lifecycle-operations/${planned.id}`, headers: { cookie: adminCookie } })).json().operation
      const blocked = mode === 'rejected_destination' || mode === 'unavailable_source'
      expect(state).toMatchObject(blocked ? { status: 'manual_recovery_required', failureReasonCode: 'requirements_changed_after_move' } : { status: 'closed', failureReasonCode: null })
      expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1', [seeded.caseId])).rows[0].lifecycle_status).toBe(blocked ? 'open' : 'closed')
      expect((await pool.query('SELECT relative_path FROM case_locations WHERE case_id=$1', [seeded.caseId])).rows[0].relative_path).toBe(planned.destination.relativePath)
      expect((await pool.query('SELECT relative_path FROM tracked_files WHERE id=$1', [observed[0]!.id])).rows[0].relative_path).toBe(`${seeded.openPath}/EVRAK/${observed[0]!.fileName}`)
    }, 60_000,
  )

  it('kapanis evrakini yetkili profil ile sigortaciya ozel anlasmadan ayri degerlendirir', async () => {
    const authorized = await seedCase('34 YET 022', true, { insurerId: insurerWithoutAgreementId, serviceId: authorizedServiceId })
    const authorizedPlan = caseLifecycleOperationResponseSchema.parse((await planClose(authorized.caseId, {
      expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal',
    })).json()).operation
    expect(authorizedPlan.requirementSummary.serviceEligibility).toMatchObject({
      status: 'eligible', agreementStatus: 'control_required', serviceType: 'authorized', isAuthorized: true,
    })
    expect(authorizedPlan.requirementSummary.requirements.filter((item) =>
      ['closure.delivery_release_assignment', 'closure.commitment'].includes(item.requirementCode)).map((item) => item.status)).toEqual(['missing', 'missing'])

    const agreed = await seedCase('34 ANL 022', true, { insurerId, serviceId: agreedPrivateServiceId })
    const agreedPlan = caseLifecycleOperationResponseSchema.parse((await planClose(agreed.caseId, {
      expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal',
    })).json()).operation
    expect(agreedPlan.requirementSummary.serviceEligibility).toMatchObject({
      status: 'eligible', agreementStatus: 'agreed', serviceType: 'private', isInsurerAgreed: true,
    })

    const unknown = await seedCase('34 BEL 022', true, { insurerId: insurerWithoutAgreementId, serviceId: agreedPrivateServiceId })
    const unknownPlan = caseLifecycleOperationResponseSchema.parse((await planClose(unknown.caseId, {
      expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal',
    })).json()).operation
    expect(unknownPlan.requirementSummary.serviceEligibility).toMatchObject({
      status: 'control_required', agreementStatus: 'control_required', requiresHumanReview: true,
    })
    expect(unknownPlan.requirementSummary.requirements.filter((item) =>
      ['closure.delivery_release_assignment', 'closure.commitment'].includes(item.requirementCode)).map((item) => item.status)).toEqual(['control_required', 'control_required'])
  }, 60_000)

  it('401, rol 403, tenant 404 ve stale version guvenli reddedilir; mutlak yol/secret sizmaz', async () => {
    const seeded = await seedCase('34 GUV 021', true)
    const payload = { expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal' }
    expect((await planClose(seeded.caseId, payload, '')).statusCode).toBe(401)
    expect((await planClose(seeded.caseId, payload, secretaryCookie)).statusCode).toBe(403)
    expect((await planClose(seeded.caseId, payload, otherCookie)).statusCode).toBe(404)
    expect((await planClose(seeded.caseId, { ...payload, expectedCaseVersion: 2 })).statusCode).toBe(409)
    const response = await planClose(seeded.caseId, payload)
    const serialized = JSON.stringify(response.json())
    expect(serialized).not.toContain(root)
    expect(serialized).not.toContain(PASSWORD)
    expect(serialized).not.toMatch(/[A-Za-z]:[/\\]/)
    const leak = await pool.query(
      `SELECT count(*)::int AS n FROM audit_events
       WHERE details::text ~ '[A-Za-z]:[/\\\\]' OR strpos(details::text,chr(92))>0
          OR details::text ILIKE $1 OR details::text ILIKE $2`, [`%${root}%`, `%${PASSWORD}%`],
    )
    expect(leak.rows[0]).toEqual({ n: 0 })
  })

  it.each(['manual', 'stale', 'exhausted-result', 'exhausted-lease', 'content-conflict'] as const)(
    'terminal Agent failure propagates to lifecycle: %s', async (failure) => {
      const seeded = await seedCase(`34 FLR ${100 + ['manual', 'stale', 'exhausted-result', 'exhausted-lease', 'content-conflict'].indexOf(failure)}`, true)
      const planned = caseLifecycleOperationResponseSchema.parse((await planClose(seeded.caseId, {
        expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal',
      })).json()).operation
      expect((await approve(seeded.caseId, planned)).statusCode).toBe(202)
      const job = await agentClient.claim()
      expect(job?.payload.kind).toBe('file_operation')
      if (job === null || job.payload.kind !== 'file_operation') throw new Error('expected lifecycle job')
      const errorCode = failure === 'manual' ? 'manual_drift_detected'
        : failure === 'stale' ? 'source_changed_since_plan'
          : failure === 'content-conflict' ? 'case_content_conflict'
            : failure === 'exhausted-result' ? 'access_denied' : 'attempts_exhausted'
      if (failure === 'exhausted-lease') {
        // Crash after the real move, before the result reaches the API.
        expect(await executeFileOperation(agentConfig.roots, job.payload)).toMatchObject({ outcome: 'verified' })
        await pool.query("UPDATE jobs SET attempt_count=max_attempts,lease_expires_at=now()-interval '1 second' WHERE id=$1", [job.id])
        expect(await agentClient.claim()).toBeNull()
      } else {
        if (failure === 'manual') {
          const destination = join(root, ...planned.destination.relativePath.split('/'))
          await mkdir(destination, { recursive: true })
          await writeFile(join(destination, 'foreign.txt'), 'unrelated contents')
        } else if (failure === 'stale') {
          const changedAt = new Date(Date.parse(job.payload.plannedAt) + 5_000)
          await utimes(join(root, ...seeded.openPath.split('/'), 'EVRAK', 'sentetik.txt'), changedAt, changedAt)
        } else if (failure === 'exhausted-result') await pool.query('UPDATE jobs SET attempt_count=max_attempts WHERE id=$1', [job.id])
        const result = failure === 'exhausted-result' || failure === 'content-conflict' ? { outcome: 'failed' as const, errorCode }
          : await executeFileOperation(agentConfig.roots, job.payload)
        expect(result).toMatchObject({ outcome: 'failed', errorCode })
        expect(await agentClient.reportResult(job.id, result)).toMatchObject({ status: 'dead_letter' })
      }
      const response = await app.inject({ method: 'GET',
        url: `/api/v1/cases/${seeded.caseId}/lifecycle-operations/${planned.id}`, headers: { cookie: adminCookie } })
      // An expired final lease may have moved files before losing its report.
      const status = failure === 'manual' || failure === 'exhausted-lease' ? 'manual_recovery_required' : 'failed'
      expect(caseLifecycleOperationResponseSchema.parse(response.json()).operation).toMatchObject({ status, failureReasonCode: errorCode })
      expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1', [seeded.caseId])).rows[0])
        .toEqual({ lifecycle_status: 'open' })
      if (failure === 'exhausted-lease') {
        await expect(access(join(root, ...seeded.openPath.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
        await expect(access(join(root, ...planned.destination.relativePath.split('/')))).resolves.toBeUndefined()
      } else await expect(access(join(root, ...seeded.openPath.split('/')))).resolves.toBeUndefined()
      expect((await pool.query('SELECT count(*)::int AS n FROM audit_events WHERE action=$1 AND resource_id=$2',
        [`case_lifecycle.${status}`, planned.id])).rows[0]).toEqual({ n: 1 })
      const next = await planClose(seeded.caseId, { expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal' })
      // Failed moves retain their destination reservation until reconciled.
      expect(next.statusCode).toBe(failure === 'stale' ? 201 : 409)
    }, 60_000,
  )

  it('transient Agent failure retries the same close operation and completes the move', async () => {
    const seeded = await seedCase('34 AUD 104', true)
    const planned = caseLifecycleOperationResponseSchema.parse((await planClose(seeded.caseId, {
      expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal',
    })).json()).operation
    expect((await approve(seeded.caseId, planned)).statusCode).toBe(202)
    const job = await agentClient.claim()
    if (job === null || job.payload.kind !== 'file_operation') throw new Error('expected lifecycle job')
    expect((await pool.query('SELECT status FROM case_lifecycle_operations WHERE id=$1', [planned.id])).rows[0]).toEqual({ status: 'queued' })
    expect((await pool.query('SELECT status FROM case_file_operations WHERE id=$1', [job.payload.operationId])).rows[0]).toEqual({ status: 'queued' })
    await agentClient.heartbeat(job.id, 'applying')
    expect((await pool.query('SELECT status FROM case_lifecycle_operations WHERE id=$1', [planned.id])).rows[0]).toEqual({ status: 'moving' })
    const fileLock = { applications: [{ pid: 1234, name: 'WINWORD' }], truncated: false }
    expect(await agentClient.reportResult(job.id, { outcome: 'failed', errorCode: 'file_locked', fileLock })).toMatchObject({ status: 'pending' })
    expect((await pool.query('SELECT status,failure_reason_code FROM case_lifecycle_operations WHERE id=$1', [planned.id])).rows[0])
      .toEqual({ status: 'queued', failure_reason_code: 'file_locked' })
    const readUrl = `/api/v1/cases/${seeded.caseId}/lifecycle-operations/${planned.id}`
    expect((await app.inject({ method: 'GET', url: readUrl, headers: { cookie: adminCookie } })).json().operation.linkedFileOperation.fileLock).toEqual(fileLock)
    expect((await app.inject({ method: 'GET', url: readUrl, headers: { cookie: otherCookie } })).statusCode).toBe(404)
    expect((await pool.query("SELECT details->'fileLock' AS lock FROM audit_events WHERE resource_id=$1 AND action='file_operation.failed'", [job.payload.operationId])).rows[0]?.lock).toEqual(fileLock)
    expect((await planClose(seeded.caseId, { expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal' })).statusCode).toBe(409)
    await pool.query('UPDATE jobs SET next_attempt_at=now() WHERE id=$1', [job.id])
    expect(await runOnce(agentClient, agentConfig)).toMatchObject({ kind: 'reported', reported: { status: 'succeeded' } })
    expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1', [seeded.caseId])).rows[0]).toEqual({ lifecycle_status: 'closed' })
    expect((await pool.query('SELECT file_lock FROM case_file_operations WHERE id=$1', [job.payload.operationId])).rows[0]?.file_lock).toBeNull()
    await expect(access(join(root, ...seeded.openPath.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(join(root, ...planned.destination.relativePath.split('/')))).resolves.toBeUndefined()
  }, 60_000)

  it('retries an exhausted close with the same file operation and immutable recovery evidence', async () => {
    const seeded = await seedCase('34 RTY 105', false)
    await pool.query(`INSERT INTO case_folder_registrations(id,organization_id,case_id,storage_root_key,source_folder_id,source_relative_path,evidence,plan_hash,created_by_user_id)
      VALUES($1,$2,$3,$4,'9105',$5,'{}',$6,$7)`, [uuidv7(), organizationId, seeded.caseId, ROOT_KEY, seeded.openPath, 'a'.repeat(64), adminUserId])
    const planned = caseLifecycleOperationResponseSchema.parse((await planClose(seeded.caseId, {
      expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'with_missing_requirements', reason: 'Eksikler takip edilecek',
    })).json()).operation
    expect((await approve(seeded.caseId, planned)).statusCode).toBe(202)
    const job = await agentClient.claim()
    if (job === null || job.payload.kind !== 'file_operation') throw new Error('expected lifecycle job')
    await pool.query('UPDATE jobs SET attempt_count=max_attempts WHERE id=$1', [job.id])
    expect(await agentClient.reportResult(job.id, { outcome: 'failed', errorCode: 'case_not_fresh' })).toMatchObject({ status: 'dead_letter' })
    const failed = caseLifecycleOperationResponseSchema.parse((await app.inject({ method: 'GET',
      url: `/api/v1/cases/${seeded.caseId}/lifecycle-operations/${planned.id}`, headers: { cookie: adminCookie } })).json()).operation
    expect(failed).toMatchObject({ status: 'failed', canApprove: true })
    expect((await approve(seeded.caseId, failed)).statusCode).toBe(202)
    const next = await agentClient.claim()
    if (next === null || next.payload.kind !== 'file_operation') throw new Error('expected retry job')
    expect(next.id).not.toBe(job.id)
    expect(next.payload).toEqual(job.payload)
    expect(await agentClient.reportResult(next.id, await executeFileOperation(agentConfig.roots, next.payload))).toMatchObject({ status: 'succeeded' })
    expect((await pool.query('SELECT source_relative_path FROM case_folder_registrations WHERE case_id=$1', [seeded.caseId])).rows[0])
      .toEqual({ source_relative_path: planned.destination.relativePath })
    expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1', [seeded.caseId])).rows[0]).toEqual({ lifecycle_status: 'closed' })
    expect((await pool.query('SELECT status FROM jobs WHERE id=$1', [job.id])).rows[0]).toEqual({ status: 'dead_letter' })
    await expect(access(join(root, ...seeded.openPath.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(access(join(root, ...planned.destination.relativePath.split('/'), 'EVRAK/sentetik.txt'))).resolves.toBeUndefined()
  }, 60_000)

  it.each(['failed', 'stale'] as const)('replans an exhausted atomic close in %s state without discarding move evidence', async (state) => {
    const seeded = await seedCase(state === 'failed' ? '34 NEW 107' : '34 NEW 108', false)
    const input = { expectedCaseVersion: 1,expectedLocationVersion: 1,closeMode: 'with_missing_requirements',reason: 'Eksikler takip edilecek' }
    const old = caseLifecycleOperationResponseSchema.parse((await planClose(seeded.caseId,input)).json()).operation
    await approve(seeded.caseId,old)
    const job = await agentClient.claim()
    if (!job || job.payload.kind !== 'file_operation') throw Error('Expected close job')
    const result = await executeFileOperation(agentConfig.roots,job.payload,{ ...nodeFileSystemAdapter,rename: async () => { throw Object.assign(Error('locked'),{ code: 'EACCES' }) } })
    expect(result).toMatchObject({ outcome: 'failed',errorCode: 'access_denied' })
    const evidencePath = join(root,'.hasarbotu-operations',`${job.payload.operationId}-${job.payload.operationVersion}.json`)
    const evidence = await readFile(evidencePath,'utf8')
    await pool.query('UPDATE jobs SET attempt_count=max_attempts WHERE id=$1',[job.id])
    expect(await agentClient.reportResult(job.id,result)).toMatchObject({ status: 'dead_letter' })
    const replacementInput = { ...input, replaceFailedOperationId: old.id }
    if (state === 'stale') {
      await pool.query('UPDATE cases SET version=version+1 WHERE id=$1', [seeded.caseId])
      const failed = { ...old, version: (await pool.query('SELECT version FROM case_lifecycle_operations WHERE id=$1', [old.id])).rows[0].version }
      const retry = await approve(seeded.caseId, failed)
      expect(retry.statusCode).toBe(409)
      expect(retry.json().error.code).toBe('lifecycle_stale')
      replacementInput.expectedCaseVersion = 2
    }
    const blocked = await planClose(seeded.caseId, {
      expectedCaseVersion: replacementInput.expectedCaseVersion, expectedLocationVersion: 1,
      closeMode: 'normal', replaceFailedOperationId: old.id,
    })
    expect(caseLifecycleOperationResponseSchema.parse(blocked.json()).operation.status).toBe('blocked')
    expect((await pool.query('SELECT status FROM case_file_operations WHERE id=$1', [job.payload.operationId])).rows[0].status).toBe('failed')
    expect((await planClose(seeded.caseId, { ...input, expectedCaseVersion: replacementInput.expectedCaseVersion })).statusCode).toBe(409)
    expect((await planClose(seeded.caseId, { ...replacementInput, replaceFailedOperationId: uuidv7() })).statusCode).toBe(409)
    await writeFile(join(root,seeded.openPath,'EVRAK','sentetik.txt'),'güncel içerik')
    const response = await planClose(seeded.caseId, replacementInput)
    expect(response.statusCode).toBe(201)
    const fresh = caseLifecycleOperationResponseSchema.parse(response.json()).operation
    expect(fresh).toMatchObject({ status: 'approval_required',canApprove: true,linkedFileOperation: null })
    expect(await readFile(evidencePath,'utf8')).toBe(evidence)
    expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1',[seeded.caseId])).rows[0].lifecycle_status).toBe('open')
    expect((await pool.query('SELECT status,failure_reason_code FROM case_lifecycle_operations WHERE id=$1',[old.id])).rows[0]).toEqual({
      status: 'stale', failure_reason_code: state === 'stale' ? 'snapshot_changed' : 'access_denied',
    })
    await approve(seeded.caseId,fresh)
    expect((await runOnce(agentClient,agentConfig)).kind).toBe('reported')
    expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1',[seeded.caseId])).rows[0].lifecycle_status).toBe('closed')
    expect(await readFile(join(root,fresh.destination.relativePath,'EVRAK','sentetik.txt'),'utf8')).toBe('güncel içerik')
    expect(await readFile(evidencePath,'utf8')).toBe(evidence)
  },60_000)

  it.each(['source_evidence_missing','case_not_fresh','source_missing'])('retires only verified interrupted plans and keeps the original job for %s', async code => {
    const number = code==='source_evidence_missing' ? '112' : code==='source_missing' ? '113' : '114'
    const { caseId, openPath } = await seedCase('34 RES '+number, false)
    const policy = { schemaVersion: 'hasarbotu-automatic-folders/1' as const, organizationId, actorUserId: adminUserId,
      responsibleUserId: adminUserId, expertUserId: adminUserId, storageRootKey: ROOT_KEY, baselineSourceFolderIds: [], decision: 'Verified office relocation' }
    const planned = caseLifecycleOperationResponseSchema.parse((await planClose(caseId,{ expectedCaseVersion:1,expectedLocationVersion:1,
      closeMode:'with_missing_requirements',reason:'Taşıma doğrulaması için sentetik işlem' })).json()).operation
    expect((await approve(caseId,planned)).statusCode).toBe(202)
    const job = await agentClient.claim()
    if (!job || job.payload.kind!=='file_operation') throw new Error('expected file operation')
    const moved = code==='source_missing'
    if (code==='case_not_fresh') await pool.query('UPDATE jobs SET attempt_count=max_attempts WHERE id=$1',[job.id])
    await agentClient.reportResult(job.id, moved ? { outcome:'missing', errorCode:code } : code==='case_not_fresh'
      ? { outcome:'failed', errorCode:code } : { outcome:'failed',errorCode:code,
        fileOperation:{ phase:'manual_recovery_required',strategy:'atomic_rename',safeOutcomeCode:code } })
    if (moved) {
      await pool.query("UPDATE cases SET lifecycle_status='closed',workflow_stage='closed',version=version+1 WHERE id=$1",[caseId])
      await pool.query('UPDATE case_locations SET relative_path=$2,version=version+1 WHERE case_id=$1',[caseId,planned.destination.relativePath])
    }
    const folder = moved ? planned.destination.relativePath : openPath
    await pool.query(`INSERT INTO case_folder_registrations(id,organization_id,case_id,storage_root_key,source_folder_id,source_relative_path,evidence,plan_hash,created_by_user_id)
      VALUES($1,$2,$3,$4,$8,$5,'{}',$6,$7)`, [uuidv7(), organizationId, caseId, ROOT_KEY, folder, 'a'.repeat(64), adminUserId, '91'+number])
    const alert = async () => (await listFolderAlerts(pool,organizationId)).items.find(i=>i.caseId===caseId)
    expect((await alert())?.reasons[0]?.code).toBe(moved ? 'failed_move' : code)
    const selected = { caseId,operationId:job.payload.operationId,caseVersion:moved?2:1,locationVersion:moved?2:1 }
    const run = (verify: Parameters<typeof releaseInterruptedPlan>[4]) => releaseInterruptedPlan(pool,policy,'office-test',selected,verify)
    const proof = vi.fn(async () => true)
    expect(await releaseInterruptedPlan(pool,policy,'office-test',{...selected,caseVersion:9},proof)).toBe(false)
    expect(proof).not.toHaveBeenCalled()
    expect(await run(async () => false)).toBe(false)
    expect(await run(proof)).toBe(true)
    expect(proof).toHaveBeenCalledWith(expect.objectContaining({folder,other:moved?openPath:planned.destination.relativePath,backup:expect.any(Object)}))
    expect(await run(proof)).toBe(false)
    expect(await alert()).toBeUndefined()
    expect((await pool.query('SELECT status FROM jobs WHERE id=$1',[job.id])).rows[0].status).toBe(moved?'failed':'dead_letter')
    expect((await pool.query('SELECT lifecycle_status,version FROM cases WHERE id=$1',[caseId])).rows[0]).toEqual({lifecycle_status:moved?'closed':'open',version:moved?2:1})
  })

  it.each(['inventory', 'office-control'])('unblocks closure only after %s proves a standalone missing-source move reached its destination', async mode => {
    const number = mode === 'inventory' ? '109' : '110'
    const sourceId = '9' + number
    const { caseId, openPath } = await seedCase('34 EXT ' + number, false)
    const source = '2026 OFİS/_EKSİK DOSYALAR/34EXT' + number
    const destination = '2026 OFİS/Temmuz 2026/34EXT' + number
    await pool.query('UPDATE case_locations SET relative_path=$2 WHERE case_id=$1', [caseId, source])
    const headers = () => ({ cookie: adminCookie, [IDEMPOTENCY_KEY_HEADER]: uuidv7() })
    const url = `/api/v1/cases/${caseId}/file-operations`
    const plan = await app.inject({ method: 'POST', url: url + '/plan', headers: headers(),
      payload: { operationType: 'move_case_workspace', expectedLocationVersion: 1,
        destinationStorageRootKey: ROOT_KEY, destinationRelativePath: destination } })
    expect(plan.statusCode).toBe(201)
    const moveId = plan.json().operation.id
    expect((await app.inject({ method: 'POST', url: `${url}/${moveId}/approve`, headers: headers(),
      payload: { approved: true } })).statusCode).toBe(202)
    const job = await agentClient.claim()
    if (job === null || job.payload.kind !== 'file_operation') throw new Error('expected move job')
    expect(job.payload.operationId).toBe(moveId)
    expect(await agentClient.reportResult(job.id, { outcome: 'missing', errorCode: 'source_missing' })).toMatchObject({ status: 'failed' })

    await mkdir(join(root, '2026 OFİS/Temmuz 2026'), { recursive: true })
    await rename(join(root, openPath), join(root, destination))
    await pool.query("UPDATE case_locations SET relative_path=$2,version=version+1,source='imported' WHERE case_id=$1", [caseId, destination])
    await pool.query(`INSERT INTO case_folder_registrations(id,organization_id,case_id,storage_root_key,source_folder_id,source_relative_path,evidence,plan_hash,created_by_user_id)
      VALUES($1,$2,$3,$4,$8,$5,'{}',$6,$7)`, [uuidv7(), organizationId, caseId, ROOT_KEY, destination, 'b'.repeat(64), adminUserId, sourceId])
    const policy = { schemaVersion: 'hasarbotu-automatic-folders/1' as const, organizationId, actorUserId: adminUserId,
      responsibleUserId: adminUserId, expertUserId: adminUserId, storageRootKey: ROOT_KEY, baselineSourceFolderIds: [], decision: 'Verified office relocation' }
    const verifySource = vi.fn(async () => true)
    const scan = (sourceFolderId: string, sourcePresent = false) => reconcileOfficeFolderInventory(pool, policy, [
      { sourceFolderId, relativePath: destination }, ...(sourcePresent ? [{ sourceFolderId: '9911', relativePath: source }] : []),
    ], new Date().toISOString(), async () => {}, verifySource)
    const close = () => planClose(caseId, { expectedCaseVersion: 1, expectedLocationVersion: 2,
      closeMode: 'with_missing_requirements', reason: 'Sigorta şirketi ekranındaki kapanış kontrolleri onaylandı.' })
    await scan('9999')
    expect((await pool.query('SELECT status FROM case_file_operations WHERE id=$1', [moveId])).rows[0].status).toBe('failed')
    await scan(sourceId, true)
    expect(verifySource).not.toHaveBeenCalled()
    const blocked = await close()
    expect(blocked.statusCode).toBe(409)
    expect(blocked.json().error.code).toBe('file_operation_conflict')

    if (mode === 'office-control') {
      const selection = { caseId, operationId: moveId, caseVersion: 1, locationVersion: 2 }
      const verify = vi.fn(async () => true)
      await expect(reconcileOfficeMove(pool, { ...policy, actorUserId: uuidv7() }, 'control', selection, verify))
        .rejects.toThrow('folder_admin_required')
      for (const stale of [{ caseVersion: 2 }, { locationVersion: 1 }, { operationId: uuidv7() }, { caseId: uuidv7() }]) {
        expect(await reconcileOfficeMove(pool, policy, 'control', { ...selection, ...stale }, verify)).toBe(false)
      }
      expect(verify).not.toHaveBeenCalled()
      expect(await reconcileOfficeMove(pool, policy, 'control', selection, async () => false)).toBe(false)
      expect(await reconcileOfficeMove(pool, policy, 'control', selection, verify)).toBe(true)
      expect(verify).toHaveBeenCalledWith(expect.objectContaining({ standalone_source: source, relative_path: destination, source_folder_id: sourceId }))
      expect(await reconcileOfficeMove(pool, policy, 'control', selection, verify)).toBe(false)
      expect(verify).toHaveBeenCalledTimes(1)
    } else {
      verifySource.mockResolvedValueOnce(false)
      expect((await scan(sourceId)).releasedMoves).toBe(0)
      expect((await scan(sourceId)).releasedMoves).toBe(1)
      expect((await scan(sourceId)).releasedMoves).toBe(0)
    }
    expect((await pool.query('SELECT status,failure_reason_code FROM case_file_operations WHERE id=$1', [moveId])).rows[0])
      .toEqual({ status: 'stale', failure_reason_code: 'verified_external_relocation' })
    expect((await pool.query(`SELECT details->>'previousErrorCode' AS cause FROM audit_events
      WHERE resource_id=$1 AND action='file_operation.externally_reconciled'`, [moveId])).rows)
      .toEqual([{ cause: 'source_missing' }])
    expect((await pool.query('SELECT status,last_error_code FROM jobs WHERE id=$1', [job.id])).rows[0])
      .toEqual({ status: 'failed', last_error_code: 'source_missing' })
    const closure = await close()
    expect(closure.statusCode).toBe(201)
    expect((await approve(caseId, closure.json().operation)).statusCode).toBe(202)
    expect(await runOnce(agentClient, agentConfig)).toMatchObject({ kind: 'reported', reported: { status: 'succeeded' } })
    expect((await pool.query('SELECT lifecycle_status FROM cases WHERE id=$1', [caseId])).rows[0].lifecycle_status).toBe('closed')
  }, 60_000)

  it('releases a failed reservation after a verified manual move, retaining the failed lifecycle history', async () => {
    const seeded = await seedCase('34 EXT 106', false)
    const planned = caseLifecycleOperationResponseSchema.parse((await planClose(seeded.caseId, {
      expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'with_missing_requirements', reason: 'Eksikler sonradan tamamlanacak',
    })).json()).operation
    // Use the physical office layout recognized by the office-only inventory.
    const officeSource = '2026 OFİS/_EKSİK DOSYALAR/34EXT106'
    await mkdir(join(root, '2026 OFİS/_EKSİK DOSYALAR'), { recursive: true })
    await rename(join(root, seeded.openPath), join(root, officeSource))
    await pool.query('UPDATE case_locations SET relative_path=$2 WHERE case_id=$1', [seeded.caseId, officeSource])
    await pool.query("UPDATE case_lifecycle_operations SET status='cancelled' WHERE id=$1", [planned.id])
    const fresh = caseLifecycleOperationResponseSchema.parse((await planClose(seeded.caseId, {
      expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'with_missing_requirements', reason: 'Eksikler sonradan tamamlanacak',
    })).json()).operation
    expect((await approve(seeded.caseId, fresh)).statusCode).toBe(202)
    const job = await agentClient.claim()
    if (job === null || job.payload.kind !== 'file_operation') throw new Error('expected lifecycle job')
    await pool.query('UPDATE jobs SET attempt_count=max_attempts WHERE id=$1', [job.id])
    await agentClient.reportResult(job.id, { outcome: 'failed', errorCode: 'case_not_fresh' })
    await mkdir(join(root, ...fresh.destination.relativePath.split('/').slice(0, -1)), { recursive: true })
    await rename(join(root, officeSource), join(root, fresh.destination.relativePath))
    await pool.query("UPDATE cases SET lifecycle_status='closed',workflow_stage='closed',version=version+1 WHERE id=$1", [seeded.caseId])
    await pool.query("UPDATE case_locations SET relative_path=$2,version=version+1,verification_status='verified',source='imported' WHERE case_id=$1", [seeded.caseId, fresh.destination.relativePath])
    await pool.query(`INSERT INTO case_folder_registrations(id,organization_id,case_id,storage_root_key,source_folder_id,source_relative_path,evidence,plan_hash,created_by_user_id)
      VALUES($1,$2,$3,$4,'9106',$5,'{}',$6,$7)`, [uuidv7(), organizationId, seeded.caseId, ROOT_KEY, fresh.destination.relativePath, 'a'.repeat(64), adminUserId])
    const policy = { schemaVersion: 'hasarbotu-automatic-folders/1' as const, organizationId, actorUserId: adminUserId,
      responsibleUserId: adminUserId, expertUserId: adminUserId, storageRootKey: ROOT_KEY, baselineSourceFolderIds: [], decision: 'User-authorized verified manual relocation' }
    await reconcileOfficeFolderInventory(pool, policy, [{ sourceFolderId: '9106', relativePath: fresh.destination.relativePath }], new Date().toISOString(), async () => {})
    expect((await pool.query('SELECT status,failure_reason_code FROM case_file_operations WHERE id=$1', [job.payload.operationId])).rows[0])
      .toEqual({ status: 'stale', failure_reason_code: 'verified_external_relocation' })
    expect((await pool.query('SELECT status,failure_reason_code FROM case_lifecycle_operations WHERE id=$1', [fresh.id])).rows[0])
      .toEqual({ status: 'failed', failure_reason_code: 'case_not_fresh' })
    const reopenPlan = await planReopen(seeded.caseId, {
      expectedCaseVersion: 2, expectedLocationVersion: 2, reason: 'Ek inceleme', targetWorkflowStage: 'ready_to_close',
    })
    expect(reopenPlan.statusCode).toBe(201)
    const manualReopen = caseLifecycleOperationResponseSchema.parse(reopenPlan.json()).operation
    expect((await approve(seeded.caseId, manualReopen)).statusCode).toBe(202)
    const reopenJob = await agentClient.claim()
    if (reopenJob === null || reopenJob.payload.kind !== 'file_operation') throw new Error('expected reopen job')
    expect(reopenJob.payload.releaseBlockingDocuments).toBe(process.platform === 'win32' ? true : undefined)
    await pool.query('UPDATE jobs SET attempt_count=max_attempts WHERE id=$1', [reopenJob.id])
    await agentClient.reportResult(reopenJob.id, { outcome: 'failed', errorCode: 'case_not_fresh' })
    await rename(join(root, fresh.destination.relativePath), join(root, manualReopen.destination.relativePath))
    await pool.query("UPDATE cases SET lifecycle_status='open',workflow_stage='under_repair',version=version+1 WHERE id=$1", [seeded.caseId])
    await pool.query('UPDATE case_locations SET relative_path=$2,version=version+1 WHERE case_id=$1', [seeded.caseId, manualReopen.destination.relativePath])
    await pool.query('UPDATE case_folder_registrations SET source_relative_path=$2 WHERE case_id=$1', [seeded.caseId, manualReopen.destination.relativePath])
    const observation = [{ sourceFolderId: '9106', relativePath: manualReopen.destination.relativePath }]
    await reconcileOfficeFolderInventory(pool, policy, observation, new Date().toISOString(), async () => {})
    expect((await pool.query('SELECT status FROM case_file_operations WHERE id=$1', [reopenJob.payload.operationId])).rows[0]).toEqual({ status: 'stale' })
    expect((await pool.query('SELECT workflow_stage FROM cases WHERE id=$1', [seeded.caseId])).rows[0]).toEqual({ workflow_stage: 'under_repair' })
    expect((await planClose(seeded.caseId, { expectedCaseVersion: 3, expectedLocationVersion: 3, closeMode: 'with_missing_requirements', reason: 'Ek inceleme' })).statusCode).toBe(201)
  }, 60_000)

  it.each(['verified_destination', 'unverified_destination', 'later_version', 'different_path'] as const)(
    'lost move result after folder discovery: %s', async (state) => {
      const seeded = await seedCase(`34 RCV ${200 + ['verified_destination', 'unverified_destination', 'later_version', 'different_path'].indexOf(state)}`, true)
      const planned = caseLifecycleOperationResponseSchema.parse((await planClose(seeded.caseId, {
        expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal',
      })).json()).operation
      expect((await approve(seeded.caseId, planned)).statusCode).toBe(202)
      const job = await agentClient.claim()
      if (job === null || job.payload.kind !== 'file_operation') throw new Error('expected lifecycle job')
      expect(await executeFileOperation(agentConfig.roots, job.payload)).toMatchObject({ outcome: 'verified' })
      // Discovery sees the same cloud folder at its new location before the
      // move result reaches the API. This is one location revision, not a new move.
      await pool.query(`UPDATE case_locations SET relative_path=$2,version=$3,verification_status=$4 WHERE case_id=$1`, [
        seeded.caseId, state === 'different_path' ? 'unrelated/location' : planned.destination.relativePath,
        state === 'later_version' ? 3 : 2, state === 'unverified_destination' ? 'pending' : 'verified',
      ])
      await pool.query("UPDATE jobs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [job.id])
      expect((await runOnce(agentClient, agentConfig)).kind).toBe('reported')
      const lifecycle = caseLifecycleOperationResponseSchema.parse((await app.inject({
        method: 'GET', url: `/api/v1/cases/${seeded.caseId}/lifecycle-operations/${planned.id}`, headers: { cookie: adminCookie },
      })).json()).operation
      const current = (await pool.query('SELECT lifecycle_status,workflow_stage FROM cases WHERE id=$1', [seeded.caseId])).rows[0]
      if (state === 'verified_destination') {
        expect(lifecycle.status).toBe('closed')
        expect(current).toEqual({ lifecycle_status: 'closed', workflow_stage: 'closed' })
        expect((await pool.query('SELECT version FROM case_locations WHERE case_id=$1', [seeded.caseId])).rows[0]).toEqual({ version: 2 })
        expect((await pool.query('SELECT status FROM jobs WHERE id=$1', [job.id])).rows[0]).toEqual({ status: 'succeeded' })
      } else {
        expect(lifecycle).toMatchObject({ status: 'manual_recovery_required', failureReasonCode: 'location_changed_after_apply' })
        expect(current.lifecycle_status).toBe('open')
      }
    }, 60_000,
  )

  it('fiziksel move sonrasi case snapshot degisirse lifecycle kapanmaz ve manual recovery gorunur olur', async () => {
    const seeded = await seedCase('34 MAN 021', true)
    const planned = caseLifecycleOperationResponseSchema.parse((await planClose(seeded.caseId, {
      expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal',
    })).json()).operation
    expect((await approve(seeded.caseId, planned)).statusCode).toBe(202)
    await pool.query('UPDATE cases SET version=version+1,updated_at=now() WHERE id=$1', [seeded.caseId])
    expect((await runOnce(agentClient, agentConfig)).kind).toBe('reported')
    const operationResponse = await app.inject({ method: 'GET',
      url: `/api/v1/cases/${seeded.caseId}/lifecycle-operations/${planned.id}`, headers: { cookie: adminCookie } })
    expect(caseLifecycleOperationResponseSchema.parse(operationResponse.json()).operation).toMatchObject({
      status: 'manual_recovery_required', failureReasonCode: 'case_changed_after_move',
    })
    expect((await pool.query('SELECT lifecycle_status,workflow_stage FROM cases WHERE id=$1', [seeded.caseId])).rows[0])
      .toEqual({ lifecycle_status: 'open', workflow_stage: 'ready_to_close' })
    expect((await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE action='case_lifecycle.manual_recovery_required' AND resource_id=$1", [planned.id])).rows[0]).toEqual({ n: 1 })
  }, 60_000)
  it.each(['close-plan', 'reopen-plan', 'approve', 'cancel'] as const)('replays simultaneous lifecycle %s commands after row-lock contention', async kind => {
    const plates = { 'close-plan': '34 RPT 211', 'reopen-plan': '34 RPT 212', approve: '34 RPT 213', cancel: '34 RPT 214' }
    const seeded = await seedCase(plates[kind], true)
    const input = { expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'normal' }
    const key = uuidv7()
    let operation: ReturnType<typeof caseLifecycleOperationResponseSchema.parse>['operation'] | undefined
    if (kind !== 'close-plan') {
      const response = await planClose(seeded.caseId, input)
      expect(response.statusCode).toBe(201)
      operation = caseLifecycleOperationResponseSchema.parse(response.json()).operation
      if (kind === 'reopen-plan') {
        expect((await approve(seeded.caseId, operation)).statusCode).toBe(202)
        expect(await runOnce(agentClient, agentConfig)).toMatchObject({ kind: 'reported', reported: { status: 'succeeded' } })
      }
    }
    const command = () => kind === 'close-plan' ? planClose(seeded.caseId, input, adminCookie, key)
      : kind === 'reopen-plan' ? planReopen(seeded.caseId, { expectedCaseVersion: 2, expectedLocationVersion: 2, reason: 'Reviewed reopen', targetWorkflowStage: 'under_repair' }, key)
        : kind === 'approve' ? approve(seeded.caseId, operation!, key)
          : app.inject({ method: 'POST', url: `/api/v1/cases/${seeded.caseId}/lifecycle-operations/${operation!.id}/cancel`, headers: { cookie: adminCookie, [IDEMPOTENCY_KEY_HEADER]: key }, payload: { expectedVersion: operation!.version, cancelled: true } })
    const lockQuery = kind === 'cancel' ? 'SELECT id FROM case_lifecycle_operations WHERE id=$1 FOR UPDATE' : 'SELECT id FROM cases WHERE id=$1 FOR UPDATE'
    const responses = await runBehindRowLock(pool, lockQuery, [kind === 'cancel' ? operation!.id : seeded.caseId], command)
    expect(responses.map(response => response.statusCode)).toEqual(Array(5).fill(kind === 'approve' ? 202 : kind === 'cancel' ? 200 : 201))
    for (const response of responses) expect(response.json()).toEqual(responses[0]!.json())
    expect((await pool.query('SELECT 1 FROM idempotency_keys WHERE idem_key=$1', [key])).rowCount).toBe(1)
  })
})
