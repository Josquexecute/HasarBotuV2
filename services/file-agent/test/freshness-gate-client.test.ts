import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { utcDateTimeSchema } from '@hasarbotu/contracts'
import { checkCaseFreshness } from '../src/freshness-gate-client.js'
import type { FreshnessGateConfig } from '../src/config.js'
import { runOnce } from '../src/agent.js'
import type { AgentApiClient } from '../src/api-client.js'
import { executeFileOperation } from '../src/file-operation-executor.js'

// Real end-to-end test (HB-2026-171): actually spawns the REAL,
// unmodified deploy/windows-service/pcloud-session0-freshness-gate.mjs
// as a child process, exactly as agent.ts's dispatch does -- proves the
// spawn/JSON-parsing/exit-code contract genuinely works from TypeScript,
// not just that the .mjs tool works on its own (already proven in
// deploy/windows-service/pcloud-session0-freshness-gate.test.mjs and via
// real-case validation, HB-2026-167/170).

const toolPath = resolve(
  fileURLToPath(new URL('.', import.meta.url)),
  '..', '..', '..', 'deploy', 'windows-service', 'pcloud-session0-freshness-gate.mjs',
)

function sha256Of(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

describe('checkCaseFreshness (real spawn of pcloud-session0-freshness-gate.mjs)', () => {
  let root: string
  let targetRoot: string
  let attestationStoreDirectory: string
  let databasePath: string
  const topLevelFolderName = 'KAYNAK'

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'hb-freshness-client-'))
    targetRoot = join(root, 'HEDEF', topLevelFolderName)
    attestationStoreDirectory = join(root, 'attestations')
    await mkdir(attestationStoreDirectory, { recursive: true })
    databasePath = join(root, 'data.db')
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  async function buildCaseFixture(caseRelativePath: string, fileId: number, hash: number, bytes: string): Promise<void> {
    const caseDir = join(targetRoot, caseRelativePath)
    await mkdir(caseDir, { recursive: true })
    await writeFile(join(caseDir, 'a.pdf'), bytes)
    const database = new DatabaseSync(databasePath)
    database.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS folder (id INTEGER PRIMARY KEY, parentfolderid INTEGER NOT NULL, name TEXT NOT NULL, flags INTEGER NOT NULL, ctime INTEGER NOT NULL, mtime INTEGER NOT NULL, subdircnt INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS file (id INTEGER PRIMARY KEY, parentfolderid INTEGER NOT NULL, name TEXT NOT NULL, size INTEGER NOT NULL, hash INTEGER NOT NULL, flags INTEGER NOT NULL, ctime INTEGER NOT NULL, mtime INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS task (id INTEGER, itemid INTEGER, localitemid INTEGER, newitemid INTEGER);
      CREATE TABLE IF NOT EXISTS fstask (id INTEGER, fileid INTEGER);
    `)
    const topRow = database.prepare('SELECT id FROM folder WHERE parentfolderid = 0 AND name = ?').get(topLevelFolderName)
    if (topRow === undefined) {
      database.exec(`INSERT INTO folder VALUES (100, 0, '${topLevelFolderName}', 0, 1, 1, 1);`)
    }
    const caseFolderIdRow = database.prepare('SELECT id FROM folder WHERE parentfolderid = 100 AND name = ?').get(caseRelativePath)
    let caseFolderId = 200 + fileId
    if (caseFolderIdRow === undefined) {
      database.exec(`INSERT INTO folder VALUES (${caseFolderId}, 100, '${caseRelativePath}', 0, 1, 1, 0);`)
    } else {
      caseFolderId = Number((caseFolderIdRow as { id: bigint | number }).id)
    }
    database.exec(`INSERT INTO file VALUES (${fileId}, ${caseFolderId}, 'a.pdf', ${bytes.length}, ${hash}, 0, 1, 1);`)
    database.close()
  }

  async function writeAttestation(fileId: number, hash: number, caseRelativePath: string, bytes: string): Promise<void> {
    const record = {
      SchemaVersion: 'hasarbotu-pcloud-source-attestation-record/1.0.0',
      FileId: String(fileId),
      PCloudHash: String(hash),
      RelativePath: `${caseRelativePath}\\a.pdf`,
      SizeBytes: bytes.length,
      Sha256: sha256Of(bytes),
      AttestedAtUtc: new Date().toISOString(),
      AttestedBy: 'test',
    }
    const fileName = `attestation-${fileId}-${hash < 0 ? `neg${(-hash).toString(16)}` : `pos${hash.toString(16)}`}.json`
    const json = JSON.stringify(record, null, 2)
    await writeFile(join(attestationStoreDirectory, fileName), json, 'utf8')
    const hashHex = createHash('sha256').update(json, 'utf8').digest('hex')
    await writeFile(join(attestationStoreDirectory, `${fileName}.sha256`), `${hashHex}  ${fileName}\n`, 'utf8')
  }

  function gateConfig(): FreshnessGateConfig {
    return { toolPath, pcloudLocalDatabasePath: databasePath, topLevelFolderName, attestationStoreDirectory }
  }

  // Leave time for the real child process's 30-second deadline and fixture setup.
  it('gercek attest edilmis, degismemis bir vaka icin ready=true doner', { timeout: 40_000 }, async () => {
    const bytes = 'gercek-uctan-uca-icerik'
    await buildCaseFixture('00AAA000', 8001, 111, bytes)
    await writeAttestation(8001, 111, '00AAA000', bytes)

    const result = await checkCaseFreshness(gateConfig(), targetRoot, '00AAA000')
    expect(result.ready).toBe(true)
    expect(result.caseStatus).toBe('ready')
  })

  it('real gate provisions an absent workspace and resumes a lost result without duplicating folders', async () => {
    await buildCaseFixture('existing', 9001, 111, 'unrelated content')
    const payload = { kind: 'workspace' as const, workspaceId: '01900000-0000-7000-8000-000000000003', storageRootKey: 'main', relativePath: 'new/year/case', requiredSubdirectories: ['EVRAK', 'HASAR', 'OLAY YERİ', 'ONARIM', 'DEĞER KAYBI'] as const }
    const config = { apiBaseUrl: '', agentId: 'test', agentSecret: 'test', roots: { main: targetRoot }, leaseSeconds: 30, pollIntervalMs: 1, freshnessGate: gateConfig() }
    const reports: unknown[] = []
    let loseResult = true
    const client = { claim: async () => ({ id: 'same-job', payload, leaseExpiresAt: new Date(Date.now() + 120_000).toISOString() }), heartbeat: async () => ({ leaseExpiresAt: new Date(Date.now() + 120_000).toISOString() }), reportResult: async (_id: string, input: unknown) => {
      reports.push(input)
      if (loseResult) { loseResult = false; throw new Error('lost result') }
      return { acknowledged: true }
    } } as unknown as AgentApiClient
    await expect(runOnce(client, config)).rejects.toThrow('lost result')
    expect(await runOnce(client, config)).toMatchObject({ kind: 'reported', outcome: 'verified' })
    expect(reports).toEqual([{ outcome: 'verified' }, { outcome: 'verified' }])
    const { readdir } = await import('node:fs/promises')
    expect((await readdir(join(targetRoot, payload.relativePath))).sort()).toEqual(['.hasarbotu-workspace.json', ...payload.requiredSubdirectories].sort())
    expect((await checkCaseFreshness(gateConfig(), targetRoot, payload.relativePath, { operation: 'workspace', workspaceId: payload.workspaceId })).ready).toBe(true)
    expect((await checkCaseFreshness(gateConfig(), targetRoot, payload.relativePath, { operation: 'workspace', workspaceId: '01900000-0000-7000-8000-000000000099' })).ready).toBe(false)
    expect((await checkCaseFreshness(gateConfig(), targetRoot, payload.relativePath, { operation: 'workspace' })).ready).toBe(false)
    // Directory provisioning readiness must never confer content freshness.
    expect((await checkCaseFreshness(gateConfig(), targetRoot, payload.relativePath)).ready).toBe(false)
    await writeFile(join(targetRoot, payload.relativePath, 'unverified.pdf'), 'new content')
    expect((await checkCaseFreshness(gateConfig(), targetRoot, payload.relativePath, { operation: 'workspace' })).ready).toBe(false)
  })

  it('moves an attested source into a new destination through the real freshness gate', async () => {
    const bytes = 'verified claim document'
    await buildCaseFixture('00AAA000', 8101, 111, bytes)
    await writeAttestation(8101, 111, '00AAA000', bytes)
    expect(await checkCaseFreshness(gateConfig(), targetRoot, '00AAA000', { expectedSourceFolderId: '8302' }))
      .toMatchObject({ ready: false, reason: 'pcloud_folder_identity_mismatch' })
    const payload = {
      kind: 'file_operation' as const, operationId: '01900000-0000-7000-8000-000000000021', operationVersion: 1,
      operationType: 'move_case_workspace' as const, strategy: 'atomic_rename' as const,
      source: { storageRootKey: 'main', relativePath: '00AAA000' },
      folderIdentity: { kind: 'pcloud' as const, sourceFolderId: '8301' },
      destination: { storageRootKey: 'main', relativePath: 'CLOSED/00AAA000' },
      plannedAt: new Date(Date.now() + 5000).toISOString(), stagingRelativePath: '.hasarbotu-staging/op-21', temporaryRelativePath: '.hasarbotu-rename-op-21',
    }
    const config = { apiBaseUrl: '', agentId: 'test', agentSecret: 'test', roots: { main: targetRoot }, leaseSeconds: 30, pollIntervalMs: 1, freshnessGate: gateConfig() }
    const client = { claim: async () => ({ id: 'move-job', payload, leaseExpiresAt: new Date(Date.now() + 120_000).toISOString() }), heartbeat: async () => ({ leaseExpiresAt: new Date(Date.now() + 120_000).toISOString() }), reportResult: async () => ({ acknowledged: true }) } as unknown as AgentApiClient
    expect(await runOnce(client, config)).toMatchObject({ kind: 'reported', outcome: 'verified' })
    const { readFile, stat } = await import('node:fs/promises')
    expect(await readFile(join(targetRoot, payload.destination.relativePath, 'a.pdf'), 'utf8')).toBe(bytes)
    await expect(stat(join(targetRoot, payload.source.relativePath))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('recovers a moved source after the result was lost, with the real gate and persisted operation evidence', async () => {
    const bytes = 'verified-before-the-reply-was-lost'
    await buildCaseFixture('00REC000', 8011, 333, bytes)
    await writeAttestation(8011, 333, '00REC000', bytes)
    const payload = { kind: 'file_operation' as const, operationId: 'lost-reply-operation', operationVersion: 2,
      operationType: 'rename_case_workspace' as const, source: { storageRootKey: 'main', relativePath: '00REC000' },
      folderIdentity: { kind: 'pcloud' as const, sourceFolderId: '8211' },
      destination: { storageRootKey: 'main', relativePath: 'closed-case' }, strategy: 'atomic_rename' as const,
      plannedAt: utcDateTimeSchema.parse(new Date(Date.now() + 60_000).toISOString()), stagingRelativePath: '.hasarbotu-staging/lost-reply', temporaryRelativePath: 'temporary-case' }
    expect((await executeFileOperation({ main: targetRoot }, payload)).outcome).toBe('verified')
    const database = new DatabaseSync(databasePath)
    database.prepare("UPDATE folder SET name='closed-case' WHERE name='00REC000'").run()
    database.close()
    expect((await checkCaseFreshness(gateConfig(), targetRoot, '00REC000')).ready).toBe(false)
    expect((await checkCaseFreshness(gateConfig(), targetRoot, 'closed-case')).ready).toBe(true)
    const config = { apiBaseUrl: '', agentId: 'test', agentSecret: 'test', roots: { main: targetRoot }, leaseSeconds: 30, pollIntervalMs: 1, freshnessGate: gateConfig() }
    let reported: unknown
    const client = { claim: async () => ({ id: 'lost-reply-job', payload, leaseExpiresAt: new Date(Date.now() + 120_000).toISOString() }),
      heartbeat: async () => ({ leaseExpiresAt: new Date(Date.now() + 120_000).toISOString() }),
      reportResult: async (_id: string, result: unknown) => { reported = result; return { acknowledged: true } },
    } as unknown as AgentApiClient
    await runOnce(client, config)
    expect(reported).toMatchObject({ outcome: 'verified', fileOperation: { phase: 'destination_verified', safeOutcomeCode: 'recovered_after_rename' } })
    const unrelated = { ...payload, operationId: 'different-operation' }
    await runOnce({ ...client, claim: async () => ({ id: 'unrelated-job', payload: unrelated, leaseExpiresAt: new Date(Date.now() + 120_000).toISOString() }) } as unknown as AgentApiClient, config)
    expect(reported).toMatchObject({ fileOperation: { phase: 'manual_recovery_required', safeOutcomeCode: 'source_evidence_missing' } })
  })

  it('attestation olmayan gercek bir vaka icin fail-closed ready=false doner (asla sessizce ready degil)', async () => {
    const bytes = 'attest-edilmemis-icerik'
    await buildCaseFixture('00BBB000', 8002, 222, bytes)
    // Kasitli olarak attestation UYETMEDI.

    const result = await checkCaseFreshness(gateConfig(), targetRoot, '00BBB000')
    expect(result.ready).toBe(false)
    expect(result.caseStatus).toBe('unknown')
  })

  it('freshnessGate yapilandirilmamissa (undefined) fail-closed reddedilir, spawn bile denenmez', async () => {
    const result = await checkCaseFreshness(undefined, targetRoot, '00CCC000')
    expect(result.ready).toBe(false)
    if (result.ready) throw new Error('unreachable -- asserted above')
    expect(result.reason).toBe('freshness_gate_not_configured')
  })

  it('arac dosyasi olmayan bir yola isaret ederse fail-closed hata olarak raporlanir, exception firlatmaz', async () => {
    const brokenConfig: FreshnessGateConfig = {
      toolPath: join(root, 'hic-boyle-bir-arac-yok.mjs'),
      pcloudLocalDatabasePath: databasePath,
      topLevelFolderName,
      attestationStoreDirectory,
    }
    const result = await checkCaseFreshness(brokenConfig, targetRoot, '00AAA000')
    expect(result.ready).toBe(false)
  })
})
