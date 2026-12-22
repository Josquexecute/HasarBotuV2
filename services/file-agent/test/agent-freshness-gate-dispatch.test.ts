import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentApiClient } from '../src/api-client.js'
import type { AgentConfig } from '../src/config.js'

// HB-2026-171: agent.ts'in KENDİ dispatch mantığının, kritik (yazan)
// işlemleri gerçekten çalıştırmadan ÖNCE freshness gate'i doğru
// çağırdığını ve NOT-READY durumunda gerçek executor'ı HİÇ çağırmadığını
// (yalnız errorCode döndürdüğünü değil, workspace'in GERÇEKTEN diskte
// oluşmadığını da) kanıtlar. checkCaseFreshness mock'lanır -- kendi
// gerçek uçtan uca davranışı freshness-gate-client.test.ts'de zaten
// ayrı, gerçek bir spawn ile kanıtlandı; burada yalnız DISPATCH
// KATMANI test edilir.
vi.mock('../src/freshness-gate-client.js', () => ({
  checkCaseFreshness: vi.fn(),
}))

const { checkCaseFreshness } = await import('../src/freshness-gate-client.js')
const { runOnce } = await import('../src/agent.js')
const windowsLocks = await import('../src/windows-lock-diagnostics.js')

describe('agent.ts kritik islem freshness gate dispatch', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'hb-freshness-dispatch-'))
    vi.mocked(checkCaseFreshness).mockReset()
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  })

  function baseConfig(): AgentConfig {
    return {
      apiBaseUrl: 'http://127.0.0.1:3100',
      agentId: 'agent-1',
      agentSecret: 'not-logged',
      roots: { 'test-root': root },
      leaseSeconds: 30,
      pollIntervalMs: 1,
      freshnessGate: {
        toolPath: 'unused-in-this-mocked-test.mjs',
        pcloudLocalDatabasePath: 'unused.db',
        topLevelFolderName: 'KAYNAK',
        attestationStoreDirectory: 'unused-store',
      },
    }
  }

  it('does not create a workspace or report success after losing the lease', async () => {
    vi.mocked(checkCaseFreshness).mockResolvedValue({ ready: true, caseStatus: 'ready' })
    const reportResult = vi.fn()
    const client = {
      claim: vi.fn().mockResolvedValue({ id: 'lost-job', leaseExpiresAt: new Date(Date.now() + 120_000).toISOString(), payload: { kind: 'workspace', storageRootKey: 'test-root', relativePath: 'lost-workspace', requiredSubdirectories: ['EVRAK'] } }),
      heartbeat: vi.fn().mockResolvedValue(false), reportResult,
    } as unknown as AgentApiClient
    await expect(runOnce(client, baseConfig())).rejects.toThrow('job_lease_lost')
    expect(reportResult).not.toHaveBeenCalled()
    await expect(stat(join(root, 'lost-workspace'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('workspace isi: freshness NOT-READY ise provisionCaseWorkspace HIC calismaz (klasor GERCEKTEN olusmaz), case_not_fresh raporlanir', async () => {
    vi.mocked(checkCaseFreshness).mockResolvedValue({ ready: false, caseStatus: 'unknown', reason: 'case_status_unknown' })
    const job = {
      leaseExpiresAt: new Date(Date.now() + 120_000).toISOString(),
      id: 'job-1',
      payload: {
        kind: 'workspace',
        storageRootKey: 'test-root',
        relativePath: '00AAA000',
        requiredSubdirectories: ['EVRAK', 'HASAR', 'OLAY YERİ', 'ONARIM', 'DEĞER KAYBI'],
      },
    }
    const reportResult = vi.fn().mockResolvedValue({ acknowledged: true })
    const client = {
      claim: vi.fn().mockResolvedValue(job),
      heartbeat: vi.fn().mockImplementation(async () => ({ leaseExpiresAt: new Date(Date.now() + 120_000).toISOString() })),
      reportResult,
    } as unknown as AgentApiClient

    const result = await runOnce(client, baseConfig())

    expect(checkCaseFreshness).toHaveBeenCalledWith(baseConfig().freshnessGate, root, '00AAA000', { operation: 'workspace' })
    expect(result.kind).toBe('reported')
    expect(reportResult).toHaveBeenCalledWith('job-1', expect.objectContaining({ outcome: 'failed', errorCode: 'case_not_fresh' }))
    // Gercek, bagimsiz dogrulama: workspace klasoru GERCEKTEN olusmadi.
    await expect(stat(join(root, '00AAA000'))).rejects.toThrow()
  })

  it('workspace isi: freshness READY ise provisionCaseWorkspace GERCEKTEN calisir, klasor GERCEKTEN olusur', async () => {
    vi.mocked(checkCaseFreshness).mockResolvedValue({ ready: true, caseStatus: 'ready' })
    const job = {
      leaseExpiresAt: new Date(Date.now() + 120_000).toISOString(),
      id: 'job-2',
      payload: {
        kind: 'workspace',
        workspaceId: '01900000-0000-7000-8000-000000000002',
        storageRootKey: 'test-root',
        relativePath: '00BBB000',
        requiredSubdirectories: ['EVRAK', 'HASAR', 'OLAY YERİ', 'ONARIM', 'DEĞER KAYBI'],
      },
    }
    const client = {
      claim: vi.fn().mockResolvedValue(job),
      heartbeat: vi.fn().mockImplementation(async () => ({ leaseExpiresAt: new Date(Date.now() + 120_000).toISOString() })),
      reportResult: vi.fn().mockResolvedValue({ acknowledged: true }),
    } as unknown as AgentApiClient

    await runOnce(client, baseConfig())

    const created = await stat(join(root, '00BBB000'))
    expect(created.isDirectory()).toBe(true)
  })

  it('freshnessGate yapilandirilmamis (undefined) olsa bile gercek checkCaseFreshness cagirilir -- dispatch, konfigurasyon eksikligini KENDI basina varsaymaz', async () => {
    vi.mocked(checkCaseFreshness).mockResolvedValue({ ready: false, caseStatus: 'unknown', reason: 'freshness_gate_not_configured' })
    const config: AgentConfig = { ...baseConfig(), freshnessGate: undefined }
    const job = {
      leaseExpiresAt: new Date(Date.now() + 120_000).toISOString(),
      id: 'job-3',
      payload: {
        kind: 'workspace',
        storageRootKey: 'test-root',
        relativePath: '00CCC000',
        requiredSubdirectories: ['EVRAK', 'HASAR', 'OLAY YERİ', 'ONARIM', 'DEĞER KAYBI'],
      },
    }
    const reportResult = vi.fn().mockResolvedValue({ acknowledged: true })
    const client = {
      claim: vi.fn().mockResolvedValue(job),
      heartbeat: vi.fn().mockImplementation(async () => ({ leaseExpiresAt: new Date(Date.now() + 120_000).toISOString() })),
      reportResult,
    } as unknown as AgentApiClient

    await runOnce(client, config)

    expect(checkCaseFreshness).toHaveBeenCalledWith(undefined, root, '00CCC000', { operation: 'workspace' })
    expect(reportResult).toHaveBeenCalledWith('job-3', expect.objectContaining({ outcome: 'failed', errorCode: 'case_not_fresh' }))
    await expect(stat(join(root, '00CCC000'))).rejects.toThrow()
  })

  it.each([
    { destinationMismatch: false, freshnessCalls: 2, errorCode: 'case_not_fresh' },
    { destinationMismatch: false, freshnessCalls: 2, errorCode: 'case_content_conflict' },
    { destinationMismatch: true, freshnessCalls: 0, errorCode: 'folder_identity_unverified' },
  ])('file_operation hedefi $errorCode ile engellenir', async ({ destinationMismatch, freshnessCalls, errorCode }) => {
    vi.mocked(checkCaseFreshness).mockImplementation(async (_config, _rootAbsolute, relativePath) => {
      if (errorCode === 'case_content_conflict') return relativePath === 'kaynak-vaka'
        ? { ready: false, caseStatus: 'conflict', reason: 'case_status_conflict' }
        : { ready: true, caseStatus: 'ready' }
      if (relativePath === 'kaynak-vaka') return { ready: true, caseStatus: 'ready' }
      return { ready: false, caseStatus: 'unknown', reason: 'case_status_unknown' }
    })
    await mkdir(join(root, 'kaynak-vaka'), { recursive: true })
    const workspaceId = '01900000-0000-7000-8000-000000000004'
    await writeFile(join(root, 'kaynak-vaka', '.hasarbotu-workspace.json'), JSON.stringify({ schemaVersion: 'hasarbotu-workspace/1', workspaceId }))
    if (destinationMismatch) {
      await mkdir(join(root, 'hedef-vaka'))
      await writeFile(join(root, 'hedef-vaka', '.hasarbotu-workspace.json'), JSON.stringify({
        schemaVersion: 'hasarbotu-workspace/1', workspaceId: '01900000-0000-7000-8000-000000000005',
      }))
      await writeFile(join(root, 'hedef-vaka', 'other-case.txt'), 'other case data')
    }
    const job = {
      leaseExpiresAt: new Date(Date.now() + 120_000).toISOString(),
      id: 'job-4',
      payload: {
        kind: 'file_operation',
        operationId: 'op-1',
        operationVersion: 1,
        operationType: 'move_case_workspace',
        source: { storageRootKey: 'test-root', relativePath: 'kaynak-vaka' },
        folderIdentity: { kind: 'workspace', workspaceId },
        destination: { storageRootKey: 'test-root', relativePath: 'hedef-vaka' },
        strategy: 'atomic_rename',
        plannedAt: new Date().toISOString(),
        stagingRelativePath: 'staging',
        temporaryRelativePath: 'temp',
      },
    }
    const reportResult = vi.fn().mockResolvedValue({ acknowledged: true })
    const client = {
      claim: vi.fn().mockResolvedValue(job),
      heartbeat: vi.fn().mockImplementation(async () => ({ leaseExpiresAt: new Date(Date.now() + 120_000).toISOString() })),
      reportResult,
    } as unknown as AgentApiClient

    await runOnce(client, baseConfig())

    expect(checkCaseFreshness).toHaveBeenCalledTimes(freshnessCalls)
    expect(reportResult).toHaveBeenCalledWith('job-4', expect.objectContaining({ outcome: 'failed', errorCode }))
    // Gercek, bagimsiz dogrulama: kaynak klasoru YERINDE KALDI, tasinmadi.
    const sourceStillThere = await stat(join(root, 'kaynak-vaka'))
    expect(sourceStillThere.isDirectory()).toBe(true)
    if (destinationMismatch) {
      await expect(readFile(join(root, 'hedef-vaka', 'other-case.txt'), 'utf8')).resolves.toBe('other case data')
    }
  })

  it.each(['lock', 'unattested', 'wrong_identity', 'destination_unverified'] as const)(
    'keeps pCloud identity, lock release and content preflight independent (%s)', async scenario => {
      await mkdir(join(root, 'source'))
      await writeFile(join(root, 'source', 'document.pdf'), 'document')
      const release = vi.spyOn(windowsLocks, 'releaseWindowsDocumentLocks').mockResolvedValue(true)
      vi.mocked(checkCaseFreshness).mockImplementation(async (_gate, _root, path) => {
        if (path === 'destination') return scenario === 'destination_unverified'
          ? { ready: false, caseStatus: 'unknown', reason: 'case_status_unknown' }
          : { ready: true, caseStatus: 'ready' }
        if (scenario === 'wrong_identity') return { ready: false, caseStatus: 'conflict', reason: 'pcloud_folder_identity_mismatch' }
        if (release.mock.calls.length) return { ready: true, caseStatus: 'ready', sourceFolderId: '42' }
        return { ready: false, caseStatus: 'unknown', reason: 'case_status_unknown', sourceFolderId: '42',
          ...(scenario !== 'unattested' ? { readBlocked: true } : {}),
        }
      })
      const reportResult = vi.fn().mockResolvedValue({ acknowledged: true })
      const client = {
        claim: vi.fn().mockResolvedValue({
          leaseExpiresAt: new Date(Date.now() + 120_000).toISOString(), id: 'pcloud-move',
          payload: {
            kind: 'file_operation', operationId: 'pcloud-move', operationVersion: 1,
            operationType: 'rename_case_workspace', strategy: 'atomic_rename', releaseBlockingDocuments: true,
            source: { storageRootKey: 'test-root', relativePath: 'source' },
            destination: { storageRootKey: 'test-root', relativePath: 'destination' },
            folderIdentity: { kind: 'pcloud', sourceFolderId: '42', registrationId: 'registration-1' },
            plannedAt: new Date().toISOString(), stagingRelativePath: 'staging', temporaryRelativePath: 'temp',
          },
        }),
        heartbeat: vi.fn().mockResolvedValue({ leaseExpiresAt: new Date(Date.now() + 120_000).toISOString() }),
        reportResult,
      } as unknown as AgentApiClient
      await runOnce(client, baseConfig())
      expect(checkCaseFreshness).toHaveBeenCalledWith(expect.anything(), root, 'source', { timeoutMs: 120_000, expectedSourceFolderId: '42' })
      if (scenario === 'lock') {
        expect(release).toHaveBeenCalledOnce()
        expect(reportResult).toHaveBeenCalledWith('pcloud-move', expect.objectContaining({ outcome: 'verified' }))
        await expect(readFile(join(root, 'destination', 'document.pdf'), 'utf8')).resolves.toBe('document')
      } else {
        expect(release).not.toHaveBeenCalled()
        expect(reportResult).toHaveBeenCalledWith('pcloud-move', expect.objectContaining({
          outcome: 'failed', errorCode: scenario === 'wrong_identity' ? 'folder_identity_unverified' : 'case_not_fresh',
        }))
        await expect(readFile(join(root, 'source', 'document.pdf'), 'utf8')).resolves.toBe('document')
      }
    },
  )
})
