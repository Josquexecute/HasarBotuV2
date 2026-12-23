import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { mkdtemp, mkdir, rename, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverPlateFolders } from '../src/cases/folder-discovery.js'
import { assertTestDatabaseUrl, runMigrations, uuidv7 } from '@hasarbotu/database'
import { caseCreateRequestSchema } from '@hasarbotu/contracts'
import { reconcileOfficeFolderInventory } from '../src/cases/office-folder-inventory.js'
import { applyFolderRegistration, planFolderRegistration } from '../src/cases/folder-registration.js'
import type { AutomaticFolderPolicy } from '../src/cases/automatic-folder-registration.js'
import { createAuditService } from '../src/audit/service.js'
import { registerAutomaticFolders } from '../src/cases/automatic-folder-registration.js'
import { listFolderManagement } from '../src/cases/folder-management-store.js'
import { createCasesWriteStore } from '../src/cases/write-store.js'

const describeDb = process.env.TEST_DATABASE_URL ? describe : describe.skip
describeDb('verified office folder inventory', () => {
  let pool: pg.Pool, policy: AutomaticFolderPolicy, sequence = 100
  beforeAll(async () => {
    const config = assertTestDatabaseUrl(process.env.TEST_DATABASE_URL!)
    pool = new pg.Pool({ connectionString: config.url })
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
    await runMigrations({ databaseUrl: config.url, quiet: true })
    const organizationId = uuidv7(), actorUserId = uuidv7()
    await pool.query("INSERT INTO organizations(id,code,name) VALUES($1,'office-inventory','Synthetic')", [organizationId])
    await pool.query("INSERT INTO users(id,organization_id,email,display_name) VALUES($1,$2,'inventory@example.test','Synthetic')", [actorUserId, organizationId])
    for (const role of ['admin','case_manager','expert']) await pool.query('INSERT INTO user_roles(user_id,role_id) SELECT $1,id FROM roles WHERE code=$2', [actorUserId, role])
    await pool.query("INSERT INTO storage_roots(id,organization_id,root_key,label) VALUES($1,$2,'office','Synthetic')", [uuidv7(), organizationId])
    policy = { schemaVersion: 'hasarbotu-automatic-folders/1', organizationId, actorUserId, responsibleUserId: actorUserId,
      expertUserId: actorUserId, storageRootKey: 'office', baselineSourceFolderIds: [], decision: 'User-authorized physical office inventory reconciliation' }
  }, 60_000)
  afterAll(async () => { await pool?.end() })
  async function register(path: string) {
    const sourceFolderId = String(++sequence)
    const plan = await planFolderRegistration(pool, policy.organizationId, { schemaVersion: 'hasarbotu-folder-registration/1',
      storageRootKey: 'office', responsibleUserId: policy.actorUserId, expertUserId: policy.actorUserId, decision: policy.decision,
      folders: [{ sourceFolderId, relativePath: path, physicallyClosed: path.includes('/KAPALI'), caseType: null,
        evidence: { kinds: [], inventoryHash: 'a'.repeat(64), evidenceHash: 'b'.repeat(64) } }] })
    await applyFolderRegistration(pool, { organizationId: policy.organizationId, actorUserId: policy.actorUserId, requestId: 'test' }, plan, plan.planHash, async () => {})
    return { sourceFolderId, relativePath: path }
  }
  const reconcile = async (folders: { sourceFolderId: string; relativePath: string }[], verify = async () => {}) => {
    // PostgreSQL timestamps retain microseconds; JS milliseconds can predate the last fixture insert.
    const { scan } = (await pool.query(`SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') scan`)).rows[0]
    return reconcileOfficeFolderInventory(pool, policy, folders, scan, verify)
  }
  it('archives deleted, out-of-scope and unbound duplicate rows, preserves children and restores returning folders', async () => {
    const keep = await register('2026 OFİS/Ekim 2026/34ABC123')
    const missing = await register('2026 OFİS/Ekim 2026/06DEF456')
    await register('2026 UZAKTAN/35GHI789')
    await pool.query(`INSERT INTO cases(id,organization_id,office_year,office_sequence,office_number,plate,plate_normalized,workflow_stage)
      VALUES($1,$2,2026,900,'2026/900','34 ABC 123','34ABC123','reporting')`, [uuidv7(), policy.organizationId])
    const registrations = (await pool.query('SELECT to_jsonb(r) snapshot FROM case_folder_registrations r ORDER BY id')).rows
    const locations = (await pool.query('SELECT to_jsonb(l) snapshot FROM case_locations l ORDER BY id')).rows
    expect(await reconcile([keep])).toMatchObject({ archived: 3, restored: 0 })
    expect((await pool.query('SELECT plate_normalized FROM cases WHERE NOT is_archived')).rows).toEqual([{ plate_normalized: '34ABC123' }])
    expect((await pool.query('SELECT to_jsonb(r) snapshot FROM case_folder_registrations r ORDER BY id')).rows).toEqual(registrations)
    expect((await pool.query('SELECT to_jsonb(l) snapshot FROM case_locations l ORDER BY id')).rows).toEqual(locations)
    expect(await reconcile([keep, missing])).toMatchObject({ archived: 0, restored: 1 })
    expect(await reconcile([keep, missing])).toMatchObject({ archived: 0, restored: 0, statusUpdated: 0 })
    const audits = await pool.query("SELECT details FROM audit_events WHERE action='case.office_inventory_reconciled'")
    expect(audits.rows.every(row => row.details.childRecordsPreserved)).toBe(true)
  })
  it('hides a manually cut pending folder moved to UZAKTAN and restores its original identity on return', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hb-office-inventory-'))
    try {
      const keep = await register('2026 OFİS/Ekim 2026/34TST501')
      const pending = await register('2026 OFİS/_EKSİK DOSYALAR/34TST502')
      for (const folder of [keep, pending]) await mkdir(join(root, folder.relativePath, 'EVRAK'), { recursive: true })
      await writeFile(join(root, pending.relativePath, 'EVRAK/retained.txt'), 'retained original bytes')
      const caseId = (await pool.query('SELECT case_id FROM case_folder_registrations WHERE source_folder_id=$1', [pending.sourceFolderId])).rows[0].case_id
      const scan = async () => (await discoverPlateFolders(root, { officeOnly: true })).map(folder => {
        const registered = [keep, pending].find(item => item.relativePath === folder.relativePath)
        if (!registered) throw new Error('unexpected fixture folder')
        return registered
      })
      await reconcile(await scan())
      const remote = '2026 UZAKTAN/_EKSİK DOSYALAR/34TST502'
      await mkdir(join(root, '2026 UZAKTAN/_EKSİK DOSYALAR'), { recursive: true })
      await rename(join(root, pending.relativePath), join(root, remote))
      expect((await scan()).map(item => item.sourceFolderId)).not.toContain(pending.sourceFolderId)
      expect(await reconcile(await scan())).toMatchObject({ archived: 1 })
      expect((await pool.query('SELECT is_archived FROM cases WHERE id=$1', [caseId])).rows[0]).toEqual({ is_archived: true })
      expect(await readFile(join(root, remote, 'EVRAK/retained.txt'), 'utf8')).toBe('retained original bytes')
      await rename(join(root, remote), join(root, pending.relativePath))
      expect(await reconcile(await scan())).toMatchObject({ restored: 1 })
      expect((await pool.query('SELECT case_id FROM case_folder_registrations WHERE source_folder_id=$1', [pending.sourceFolderId])).rows[0].case_id).toBe(caseId)
      expect((await pool.query('SELECT is_archived FROM cases WHERE id=$1', [caseId])).rows[0]).toEqual({ is_archived: false })
    } finally { await rm(root, { recursive: true, force: true }) }
  })

  it('synchronizes physically closed placement and restores the previous open stage without fabricating closure dates', async () => {
    const folder = await register('2027 OFİS/Ocak 2027/KAPALI DOSYALAR/72JKL123')
    const id = (await pool.query('SELECT case_id FROM case_folder_registrations WHERE source_folder_id=$1', [folder.sourceFolderId])).rows[0].case_id
    await pool.query("UPDATE cases SET lifecycle_status='open',workflow_stage='reporting' WHERE id=$1", [id])
    expect(await reconcile([folder])).toMatchObject({ statusUpdated: 1 })
    expect((await pool.query('SELECT lifecycle_status,workflow_stage,closed_at FROM cases WHERE id=$1', [id])).rows[0])
      .toEqual({ lifecycle_status: 'closed', workflow_stage: 'closed', closed_at: null })
    const open = { ...folder, relativePath: '2027 OFİS/Ocak 2027/72JKL123' }
    await pool.query('UPDATE case_locations SET relative_path=$1 WHERE case_id=$2', [open.relativePath, id])
    expect(await reconcile([open])).toMatchObject({ statusUpdated: 1 })
    expect((await pool.query('SELECT lifecycle_status,workflow_stage FROM cases WHERE id=$1', [id])).rows[0])
      .toEqual({ lifecycle_status: 'open', workflow_stage: 'under_repair' })
  })
  it('refuses incomplete, changed or unauthorized inventories without writing', async () => {
    const folder = await register('2026 OFİS/Ekim 2026/16MNO123')
    const before = (await pool.query('SELECT to_jsonb(c) snapshot FROM cases c ORDER BY id')).rows
    await expect(reconcile([])).rejects.toThrow('office_inventory_incomplete')
    await expect(reconcile([{ ...folder, relativePath: '2026 UZAKTAN/16MNO123' }])).rejects.toThrow('office_inventory_invalid')
    await expect(reconcile([folder], async () => { throw new Error('source_changed') })).rejects.toThrow('source_changed')
    await expect(reconcileOfficeFolderInventory(pool, { ...policy, actorUserId: uuidv7() }, [folder], new Date().toISOString(), async () => {})).rejects.toThrow('folder_admin_required')
    expect((await pool.query('SELECT to_jsonb(c) snapshot FROM cases c ORDER BY id')).rows).toEqual(before)
  })
  it('preserves a manual archive and distinguishes a replacement folder from the registered source identity', async () => {
    const manual = await register('2026 OFİS/Ekim 2026/41PRS123')
    const replaced = await register('2026 OFİS/Ekim 2026/35TUV123')
    const id = (await pool.query('SELECT case_id FROM case_folder_registrations WHERE source_folder_id=$1', [manual.sourceFolderId])).rows[0].case_id
    await pool.query('UPDATE cases SET is_archived=true WHERE id=$1', [id])
    const result = await reconcile([manual, { ...replaced, sourceFolderId: '999999' }])
    expect((await pool.query('SELECT is_archived FROM cases WHERE id=$1', [id])).rows[0].is_archived).toBe(true)
    const replacement = (await pool.query('SELECT c.id,c.is_archived FROM cases c JOIN case_folder_registrations r ON r.case_id=c.id WHERE r.source_folder_id=$1', [replaced.sourceFolderId])).rows[0]
    expect(replacement.is_archived).toBe(false)
    expect(result.inventoryIssues).toContainEqual({ caseId: replacement.id, code: 'folder_identity_mismatch', sourceFolderId: '999999' })
    expect((await pool.query("SELECT details->>'reason' AS reason FROM audit_events WHERE resource_id=$1 AND action='case.office_inventory_deferred'", [replacement.id])).rows)
      .toContainEqual({ reason: 'folder_identity_mismatch' })
  })
  it('defers a case while its workspace is being provisioned, then reconciles it after cancellation', async () => {
    const keep = await register('2026 OFİS/Ekim 2026/27YZA123'), id = uuidv7(), operation = uuidv7()
    await pool.query(`INSERT INTO cases(id,organization_id,office_year,office_sequence,office_number,plate,plate_normalized,workflow_stage)
      VALUES($1,$2,2026,901,'2026/901','34 BCD 123','34BCD123','reporting')`, [id, policy.organizationId])
    await pool.query(`INSERT INTO case_workspace_provisionings(id,organization_id,case_id,storage_root_key,relative_path,status,created_by_user_id,request_id)
      VALUES($1,$2,$3,'office','2026 OFİS/Ekim 2026/34BCD123','planned',$4,'inventory-test')`, [operation, policy.organizationId, id, policy.actorUserId])
    expect(await reconcile([keep])).toMatchObject({ inventoryDeferred: 1 })
    expect((await pool.query('SELECT is_archived FROM cases WHERE id=$1', [id])).rows[0].is_archived).toBe(false)
    await pool.query("UPDATE case_workspace_provisionings SET status='cancelled' WHERE id=$1", [operation])
    expect(await reconcile([keep])).toMatchObject({ inventoryDeferred: 0, archived: 1 })
  })
  it('preserves cases created at or after the scan boundary while reconciling older cases', async () => {
    const keep = await register('2026 OFİS/Ekim 2026/42VWX123')
    const scan = '2026-10-17T12:00:00.123456Z'
    const ids = [uuidv7(), uuidv7(), uuidv7()]
    for (const [index, offset] of [-1, 0, 1].entries()) await pool.query(`
      INSERT INTO cases(id,organization_id,office_year,office_sequence,office_number,plate,plate_normalized,workflow_stage,created_at)
      VALUES($1,$2,2026,$3,$4,'34 XYZ 123','34XYZ123','reporting',$5::timestamptz+$6*interval '1 microsecond')`,
    [ids[index], policy.organizationId, 910 + index, `2026/${910 + index}`, scan, offset])
    await reconcileOfficeFolderInventory(pool, policy, [keep], scan, async () => {})
    const rows = (await pool.query('SELECT id,is_archived FROM cases WHERE id=ANY($1::uuid[])', [ids])).rows
    expect(ids.map(id => rows.find(row => row.id === id)?.is_archived)).toEqual([true, false, false])
  })
  it('defers a missing source under manual recovery when its destination appears, preserving identity, reservation and audit', async () => {
    const folder = await register('2026 OFİS/Ekim 2026/63HST123')
    const location = (await pool.query('SELECT l.* FROM case_locations l JOIN case_folder_registrations r ON r.case_id=l.case_id WHERE r.source_folder_id=$1', [folder.sourceFolderId])).rows[0]
    const operationId = uuidv7(), destination = '2026 OFİS/Ekim 2026/KAPALI DOSYALAR/63HST123'
    await pool.query(`INSERT INTO case_file_operations(id,organization_id,case_id,operation_type,source_storage_root_key,source_relative_path,
      destination_storage_root_key,destination_relative_path,expected_location_id,expected_location_version,status,strategy,idempotency_key_hash,request_hash,failure_reason_code)
      VALUES($1,$2,$3,'move_case_workspace','office',$4,'office',$5,$6,$7,'manual_recovery_required','atomic_rename',$8,$9,'source_evidence_missing')`,
    [operationId, policy.organizationId, location.case_id, folder.relativePath, destination, location.id, location.version, 'e'.repeat(64), 'f'.repeat(64)])
    const snapshot = async () => ({
      cases: (await pool.query('SELECT to_jsonb(c) snapshot FROM cases c WHERE id=$1', [location.case_id])).rows,
      locations: (await pool.query('SELECT to_jsonb(l) snapshot FROM case_locations l WHERE case_id=$1', [location.case_id])).rows,
      registrations: (await pool.query('SELECT to_jsonb(r) snapshot FROM case_folder_registrations r WHERE case_id=$1', [location.case_id])).rows,
      operations: (await pool.query('SELECT to_jsonb(o) snapshot FROM case_file_operations o WHERE id=$1', [operationId])).rows,
      audits: (await pool.query('SELECT to_jsonb(a) snapshot FROM audit_events a WHERE resource_id=ANY($1::text[]) ORDER BY id', [[location.case_id, operationId]])).rows,
    })
    const before = await snapshot()
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await reconcile([{ ...folder, relativePath: destination }])).toMatchObject({ inventoryDeferred: 1 })
      expect(await snapshot()).toEqual(before)
    }
  })
  it('never restores or changes a same-plate occupant using another case cloud identity', async () => {
    const registered = await register('2026 OFİS/Ekim 2026/34CFN123')
    const peer = uuidv7()
    await pool.query(`INSERT INTO cases(id,organization_id,office_year,office_sequence,office_number,plate,plate_normalized,workflow_stage,is_archived)
      VALUES($1,$2,2026,899,'2026/899','34 CFN 123','34CFN123','reporting',true)`, [peer, policy.organizationId])
    await createAuditService().record(pool, { organizationId: policy.organizationId, actorUserId: policy.actorUserId,
      action: 'case.office_inventory_reconciled', entityType: 'case', entityId: peer, details: { managedArchive: true } })
    const path = '2026 OFİS/Ekim 2026/34CFN123 - 2'
    await pool.query(`INSERT INTO case_locations(id,organization_id,case_id,storage_root_key,relative_path,verification_status,source)
      VALUES($1,$2,$3,$4,$5,'verified','system')`, [uuidv7(), policy.organizationId, peer, policy.storageRootKey, path])
    const before = (await pool.query('SELECT to_jsonb(c) snapshot FROM cases c WHERE id=$1', [peer])).rows
    expect((await reconcile([{ ...registered, relativePath: path }])).inventoryDeferred).toBeGreaterThanOrEqual(1)
    expect((await pool.query('SELECT to_jsonb(c) snapshot FROM cases c WHERE id=$1', [peer])).rows).toEqual(before)
  })
  it.each([['2026 OFİS', '34CSE123'], ['2026 Ofis', '34CSE124']])('keeps a registered folder under %s visible after an ASCII case-only Windows directory rename', async (year, plate) => {
    const folder = await register(`${year}/Ekim 2026/${plate}`)
    const id = (await pool.query('SELECT case_id FROM case_folder_registrations WHERE source_folder_id=$1', [folder.sourceFolderId])).rows[0].case_id
    await reconcile([{ ...folder, relativePath: folder.relativePath.replace('Ekim', 'EKIM') }])
    expect((await pool.query('SELECT is_archived FROM cases WHERE id=$1', [id])).rows[0].is_archived).toBe(false)
  })
  it('keeps an unobserved foreign workspace visible and restores only its previously archived verified identity', async () => {
    const keep = await register('2026 OFİS/Ekim 2026/34RKS789')
    const path = '2026 OFİS/_EKSİK DOSYALAR/999SHGAA82'
    const id = uuidv7(), workspaceId = uuidv7()
    await pool.query(`INSERT INTO cases(id,organization_id,office_year,office_sequence,office_number,plate,plate_normalized,workflow_stage,created_at)
      VALUES($1,$2,2026,1221,'2026/1221','999SHGAA82','999SHGAA82','new_notification',now()-interval '1 day')`, [id, policy.organizationId])
    await pool.query(`INSERT INTO case_locations(id,organization_id,case_id,storage_root_key,relative_path,verification_status)
      VALUES($1,$2,$3,'office',$4,'verified')`, [uuidv7(), policy.organizationId, id, path])
    await pool.query(`INSERT INTO case_workspace_provisionings(id,organization_id,case_id,storage_root_key,relative_path,status)
      VALUES($1,$2,$3,'office',$4,'ready')`, [workspaceId, policy.organizationId, id, path])
    const archived = async () => (await pool.query('SELECT is_archived FROM cases WHERE id=$1', [id])).rows[0].is_archived
    await reconcile([keep])
    expect(await archived()).toBe(false)
    await pool.query('UPDATE cases SET is_archived=true WHERE id=$1', [id])
    await createAuditService().record(pool, { organizationId: policy.organizationId, actorUserId: policy.actorUserId,
      action: 'case.office_inventory_reconciled', entityType: 'case', entityId: id,
      details: { managedArchive: true, reason: 'outside_or_missing_office_folder' } })
    const observed = { relativePath: path, sourceFolderId: '91221', observationHash: 'a'.repeat(64), historicalPayloadAvailable: false }
    await reconcile([keep, observed])
    expect(await archived()).toBe(true)
    const audit = () => listFolderManagement(pool, policy.organizationId, '', false, true)
    expect((await audit()).items).toEqual([expect.objectContaining({ caseId: id, archived: true, registeredIdentity: 'workspace' })])
    const identity = { ...observed, workspaceId }
    await expect(registerAutomaticFolders(pool, policy, [identity], async () => { throw new Error('source_changed') }))
      .resolves.toMatchObject({ deferred: 1 })
    await reconcile([keep, observed])
    expect(await archived()).toBe(true)
    await expect(registerAutomaticFolders(pool, policy, [identity], async () => {})).resolves.toMatchObject({ existing: 1 })
    await reconcile([keep, observed])
    expect(await archived()).toBe(false)
    expect((await audit()).items).toEqual([])
    expect(await reconcile([keep, observed])).toMatchObject({ restored: 0 })
    expect(await archived()).toBe(false)
  })
  it.each(['traffic', 'casco'] as const)('preserves an unregistered moved %s workspace and audits unresolved identity once', async caseType => {
    const plate = caseType === 'casco' ? '34MOV257' : '06MOV258'
    const old = await register(`2026 OFİS/_EKSİK DOSYALAR/${plate}`)
    const id = (await pool.query('SELECT case_id FROM case_folder_registrations WHERE source_folder_id=$1', [old.sourceFolderId])).rows[0].case_id
    await pool.query('DELETE FROM case_folder_registrations WHERE case_id=$1', [id])
    const owner = uuidv7()
    await pool.query('INSERT INTO users(id,organization_id,email,display_name) VALUES($1,$2,$3,$4)', [owner, policy.organizationId, `${owner}@example.test`, 'Synthetic owner'])
    await pool.query("UPDATE cases SET case_type=$2,responsible_user_id=$3,created_at=now()-interval '1 year' WHERE id=$1", [id, caseType, owner])
    const before = (await pool.query('SELECT to_jsonb(c) snapshot FROM cases c WHERE id=$1', [id])).rows
    const moved = { ...old, relativePath: `2026 OFİS/Ekim 2026/${plate}` }
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await reconcile([moved])).inventoryDeferred).toBeGreaterThanOrEqual(1)
      expect((await pool.query('SELECT to_jsonb(c) snapshot FROM cases c WHERE id=$1', [id])).rows).toEqual(before)
    }
    const events = (await pool.query("SELECT actor_user_id,details FROM audit_events WHERE resource_id=$1 AND action='case.office_inventory_deferred'", [id])).rows
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ actor_user_id: policy.actorUserId, details: { reason: 'relocation_identity_unresolved', candidateCount: 1, visibilityPreserved: true } })
    expect(JSON.stringify(events)).not.toContain(plate)
    expect(JSON.stringify(events)).not.toContain('_EKSİK')
    // A plate match alone must not restore an already hidden case or relocate it.
    await pool.query('UPDATE cases SET is_archived=true,version=version+1 WHERE id=$1', [id])
    await createAuditService().record(pool, { organizationId: policy.organizationId, actorUserId: policy.actorUserId,
      action: 'case.office_inventory_reconciled', entityType: 'case', entityId: id, details: { managedArchive: true } })
    expect((await reconcile([moved])).inventoryDeferred).toBeGreaterThanOrEqual(1)
    expect((await pool.query('SELECT is_archived FROM cases WHERE id=$1', [id])).rows[0].is_archived).toBe(true)
    expect((await pool.query('SELECT relative_path FROM case_locations WHERE case_id=$1', [id])).rows[0].relative_path).toBe(old.relativePath)
  })
  it('keeps an office notice visible until its first folder is created, including a retryable failed attempt', async () => {
    const keep = await register('2026 OFİS/Ekim 2026/34KEP493')
    const { organizationId, actorUserId } = policy
    const item = await createCasesWriteStore(pool).createCase({ organizationId, actorUserId, requestId: 'notice' },
      caseCreateRequestSchema.parse({ caseType: 'traffic', plate: '34 YEN 491' }),
      { scope: 'cases.create', key: uuidv7(), requestHash: 'b'.repeat(64), buildResponse: value => ({ case: value }) })
    const id = item!.id
    await reconcile([keep])
    expect((await pool.query('SELECT is_archived,version FROM cases WHERE id=$1', [id])).rows[0]).toEqual({ is_archived: false, version: 1 })
    await pool.query(`INSERT INTO case_workspace_provisionings(id,organization_id,case_id,storage_root_key,relative_path,status,created_by_user_id,request_id)
      VALUES($1,$2,$3,'office','2026 OFİS/Ekim 2026/34YEN491','failed',$4,'first-workspace')`, [uuidv7(), organizationId, id, actorUserId])
    await reconcile([keep])
    expect((await pool.query('SELECT is_archived,version FROM cases WHERE id=$1', [id])).rows[0]).toEqual({ is_archived: false, version: 1 })
    await pool.query("UPDATE case_workspace_provisionings SET status='cancelled' WHERE case_id=$1", [id])
    await reconcile([keep])
    expect((await pool.query('SELECT is_archived FROM cases WHERE id=$1', [id])).rows[0].is_archived).toBe(true)
  })
  it('keeps the registered case visible without rebinding a folder renamed to a different plate', async () => {
    const original = await register('2026 OFİS/Ekim 2026/06PLK421')
    const changed = { ...original, relativePath: '2026 OFİS/KAPALI/06PLK422' }
    await reconcile([changed])
    await reconcile([changed])
    const row = (await pool.query(`SELECT c.is_archived,c.plate_normalized,c.lifecycle_status,l.relative_path
      FROM cases c JOIN case_locations l ON c.id=l.case_id WHERE c.plate_normalized='06PLK421'`)).rows[0]
    expect(row).toEqual({ is_archived: false, plate_normalized: '06PLK421', lifecycle_status: 'open', relative_path: original.relativePath })
  })
  it('paginates the archive audit without skipping results or including a manual removal', async () => {
    const organizationId = uuidv7(), actorUserId = uuidv7()
    await pool.query("INSERT INTO organizations(id,code,name) VALUES($1,'pagination','Synthetic')", [organizationId])
    await pool.query("INSERT INTO users(id,organization_id,email,display_name) VALUES($1,$2,'pagination@example.test','Synthetic')", [actorUserId, organizationId])
    const actor = { organizationId, actorUserId }
    const ids = Array.from({ length: 51 }, () => uuidv7()).sort()
    await pool.query(`INSERT INTO cases(id,organization_id,office_year,office_sequence,office_number,plate,plate_normalized,is_archived,workflow_stage)
      SELECT id,$1,2026,2000+seq,'2026/' || (2000+seq),'999AUD' || seq,'999AUD' || seq,true,'new_notification'
      FROM unnest($2::uuid[]) WITH ORDINALITY a(id,seq)`, [organizationId, ids])
    for (const id of ids) await createAuditService().record(pool, { ...actor,
      action: 'case.office_inventory_reconciled', entityType: 'case', entityId: id,
      details: { managedArchive: true, reason: 'outside_or_missing_office_folder' } })
    await createAuditService().record(pool, { ...actor,
      action: 'case.folder_management_changed', entityType: 'case', entityId: ids[1]!, details: { disposition: 'removed' } })
    const first = await listFolderManagement(pool, organizationId, '', true, true)
    expect(first.items.map(item => item.caseId)).toEqual(ids.filter((_, index) => index !== 1))
    expect(first.nextArchiveCursor).toBeNull()
    await createAuditService().record(pool, { ...actor,
      action: 'case.folder_management_changed', entityType: 'case', entityId: ids[1]!, details: { disposition: 'recovery_requested' } })
    const page = await listFolderManagement(pool, organizationId, '', false, true)
    expect(page.items.map(item => item.caseId)).toEqual(ids.slice(0, 50))
    const next = await listFolderManagement(pool, organizationId, '', false, true, page.nextArchiveCursor!)
    expect(next.items.map(item => item.caseId)).toEqual(ids.slice(50))
    expect(next.nextArchiveCursor).toBeNull()
  })
})
