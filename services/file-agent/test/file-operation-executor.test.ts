import { access, appendFile, lstat, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JobPayload } from '@hasarbotu/contracts'
import * as windowsLockDiagnostics from '../src/windows-lock-diagnostics.js'
import {
  buildWorkspaceManifest,
  executeFileOperation,
  nodeFileSystemAdapter,
  type FileSystemAdapter,
} from '../src/index.js'

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

describe('File Agent case workspace move/rename (sentetik filesystem)', () => {
  let base: string
  let sourceRoot: string
  let destinationRoot: string
  let sourceRelative: string

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), 'hb-file-operation-'))
    sourceRoot = join(base, 'source-root')
    destinationRoot = join(base, 'destination-root')
    sourceRelative = '2026/Temmuz 2026/34ABC123'
    await mkdir(join(sourceRoot, ...sourceRelative.split('/'), 'EVRAK'), { recursive: true })
    await mkdir(destinationRoot)
    await writeFile(join(sourceRoot, ...sourceRelative.split('/'), 'EVRAK', 'ruhsat.txt'), 'sentetik-ruhsat')
    await writeFile(join(sourceRoot, ...sourceRelative.split('/'), 'not.txt'), 'sentetik-not')
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(base, { recursive: true, force: true })
  })

  function applyPayload(overrides: Record<string, unknown> = {}): Extract<JobPayload, { kind: 'file_operation' }> {
    return {
      kind: 'file_operation' as const,
      operationId: '01900000-0000-7000-8000-000000000020',
      operationVersion: 2,
      operationType: 'move_case_workspace' as const,
      source: { storageRootKey: 'source-root', relativePath: sourceRelative },
      destination: { storageRootKey: 'source-root', relativePath: '2026/Temmuz 2026/34ABC123-YENI' },
      strategy: 'atomic_rename' as const,
      plannedAt: new Date(Date.now() + 5_000).toISOString(),
      stagingRelativePath: '.hasarbotu-staging/01900000-0000-7000-8000-000000000020',
      temporaryRelativePath: '2026/Temmuz 2026/.hasarbotu-rename-01900000-0000-7000-8000-000000000020',
      ...overrides,
    } as unknown as Extract<JobPayload, { kind: 'file_operation' }>
  }

  const roots = () => ({ 'source-root': sourceRoot, 'destination-root': destinationRoot })

  it('releases only document locks for an approved lifecycle move and retries the full validated move', async () => {
    const release = vi.spyOn(windowsLockDiagnostics, 'releaseWindowsDocumentLocks').mockResolvedValue(true)
    vi.spyOn(windowsLockDiagnostics, 'diagnoseWindowsLocks').mockResolvedValue(undefined)
    let attempts = 0
    const adapter = { ...nodeFileSystemAdapter, async rename(source: string, destination: string) {
      if (++attempts === 1) throw errno('EBUSY')
      await nodeFileSystemAdapter.rename(source, destination)
    } }
    const payload = { ...applyPayload(), releaseBlockingDocuments: true as const }
    expect(await executeFileOperation(roots(), payload, adapter)).toMatchObject({ outcome: 'verified' })
    expect(release).toHaveBeenCalledOnce()
    expect(release).toHaveBeenCalledWith(sourceRoot, sourceRelative, undefined)
    await expect(access(join(sourceRoot, sourceRelative))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(sourceRoot, payload.destination.relativePath, 'not.txt'), 'utf8')).resolves.toBe('sentetik-not')
  })

  it('keeps both copies and reports a conflict when an approved cut finds an occupied destination', async () => {
    const payload = { ...applyPayload(), releaseBlockingDocuments: true as const }
    const target = join(sourceRoot, payload.destination.relativePath)
    await mkdir(join(target, 'EVRAK'), { recursive: true })
    await writeFile(join(target, 'EVRAK', 'ruhsat.txt'), 'sentetik-ruhsat')
    await writeFile(join(target, 'not.txt'), 'sentetik-not')
    expect(await executeFileOperation(roots(), payload)).toMatchObject({
      outcome: 'failed', errorCode: 'destination_exists', fileOperation: { phase: 'manual_recovery_required' },
    })
    await expect(readFile(join(sourceRoot, sourceRelative, 'not.txt'), 'utf8')).resolves.toBe('sentetik-not')
    await expect(readFile(join(target, 'not.txt'), 'utf8')).resolves.toBe('sentetik-not')
  })

  it.skipIf(process.platform !== 'win32')('closes the Windows editor holding a document in the approved case only', async () => {
    const executable = join(base, 'SumatraPDF.exe')
    const compiler = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$ErrorActionPreference='Stop'; Add-Type -OutputType ConsoleApplication -OutputAssembly $env:HB_TEST_EDITOR -TypeDefinition 'using System;using System.IO;public static class TestEditor {public static void Main(string[] args){using(var f=File.Open(args[0],FileMode.Open,FileAccess.Read,FileShare.Read)){Console.WriteLine("ready");Console.ReadLine();}}}'`,
    ], { windowsHide: true, env: { ...process.env, HB_TEST_EDITOR: executable } })
    expect((await once(compiler, 'exit'))[0]).toBe(0)
    const from = join(sourceRoot, sourceRelative)
    const elsewhere = join(destinationRoot, 'unrelated.pdf')
    await writeFile(join(from, 'locked.pdf'), 'fixture document')
    await writeFile(elsewhere, 'outside case')
    const editors = [join(from, 'locked.pdf'), elsewhere].map(path => spawn(executable, [path], { windowsHide: true }))
    try {
      await Promise.all(editors.map(editor => once(editor.stdout, 'data')))
      const payload = { ...applyPayload(), releaseBlockingDocuments: true as const }
      const closed = once(editors[0]!, 'exit')
      const result = await executeFileOperation(roots(), payload)
      expect(result, JSON.stringify(result)).toMatchObject({ outcome: 'verified' })
      expect((await closed)[0]).toBe(1)
      expect(editors[1]!.exitCode).toBeNull()
      await expect(readFile(join(sourceRoot, payload.destination.relativePath, 'locked.pdf'), 'utf8')).resolves.toBe('fixture document')
    } finally {
      for (const editor of editors) if (editor.exitCode === null) {
        const stopped = once(editor, 'exit')
        editor.stdin.end('\n')
        await stopped
      }
    }
  }, 35_000)

  it.skipIf(process.platform !== 'win32').each(['file', 'directory'] as const)('identifies a real Windows %s handle without delete sharing and preserves all data', async kind => {
    const path = kind === 'file' ? join(sourceRoot, sourceRelative, 'not.txt') : join(sourceRoot, sourceRelative)
    const script = `$ErrorActionPreference='Stop';Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;using Microsoft.Win32.SafeHandles;public static class TestLock{[DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]public static extern SafeFileHandle CreateFile(string p,uint a,uint s,IntPtr x,uint c,uint f,IntPtr t);}'; $s=[TestLock]::CreateFile($env:HB_LOCK_TEST,1,3,[IntPtr]::Zero,3,0x02000000,[IntPtr]::Zero);if($s.IsInvalid){exit 2};try{[Console]::WriteLine('ready');[Console]::ReadLine()|Out-Null}finally{$s.Dispose()}`
    const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, env: { ...process.env, HB_LOCK_TEST: path } })
    try {
      await once(holder.stdout, 'data')
      expect(await windowsLockDiagnostics.diagnoseWindowsLocks(join(sourceRoot, sourceRelative))).toMatchObject({ applications: expect.arrayContaining([{ pid: holder.pid, name: 'powershell' }]) })
      const result = await executeFileOperation(roots(), applyPayload())
      expect(result).toMatchObject({ outcome: 'failed', errorCode: 'file_locked', fileLock: { applications: expect.arrayContaining([{ pid: holder.pid, name: 'powershell' }]) } })
      expect(await readFile(join(sourceRoot, sourceRelative, 'not.txt'), 'utf8')).toBe('sentetik-not')
      const exit = once(holder, 'exit'); holder.stdin.end('\n'); await exit
      expect(await executeFileOperation(roots(), applyPayload())).toMatchObject({ outcome: 'verified' })
    } finally {
      if (holder.exitCode === null) { const exit = once(holder, 'exit'); holder.stdin.end('\n'); await exit }
    }
  }, 35_000)

  it('rechecks the source manifest after a transient sharing violation before retrying', async () => {
    vi.spyOn(windowsLockDiagnostics, 'diagnoseWindowsLocks').mockResolvedValue(undefined)
    let attempts = 0
    const adapter = { ...nodeFileSystemAdapter, async rename(source: string, destination: string) {
      if (++attempts === 1) { await writeFile(join(source, 'not.txt'), 'changed during lock'); throw errno('EBUSY') }
      await nodeFileSystemAdapter.rename(source, destination)
    } }
    expect(await executeFileOperation(roots(), applyPayload(), adapter)).toMatchObject({ outcome: 'failed', errorCode: 'source_evidence_mismatch' })
    expect(attempts).toBe(1)
    expect(await readFile(join(sourceRoot, sourceRelative, 'not.txt'), 'utf8')).toBe('changed during lock')
  })

  it('completes a transient sharing violation without another user approval', async () => {
    vi.spyOn(windowsLockDiagnostics, 'diagnoseWindowsLocks').mockResolvedValue(undefined)
    let attempts = 0
    const adapter = { ...nodeFileSystemAdapter, async rename(source: string, destination: string) {
      if (++attempts === 1) throw errno('EBUSY')
      await nodeFileSystemAdapter.rename(source, destination)
    } }
    expect(await executeFileOperation(roots(), applyPayload(), adapter)).toMatchObject({ outcome: 'verified' })
    expect(attempts).toBe(2)
  })

  it('requires manual recovery when the source is missing, even if a destination exists', async () => {
    const payload = applyPayload()
    await nodeFileSystemAdapter.rename(join(sourceRoot, sourceRelative), join(sourceRoot, payload.destination.relativePath))
    await writeFile(join(sourceRoot, payload.destination.relativePath, 'unrelated.txt'), 'unrelated')
    const result = await executeFileOperation(roots(), payload)
    expect(result).toMatchObject({ outcome: 'failed', errorCode: 'source_evidence_missing', fileOperation: { phase: 'manual_recovery_required' } })
  })
  it('preserves both restored source and conflicting destination after an unowned external move', async () => {
    const payload = applyPayload()
    const source = join(sourceRoot, sourceRelative)
    const destination = join(sourceRoot, payload.destination.relativePath)
    const original = await buildWorkspaceManifest(nodeFileSystemAdapter, sourceRoot, sourceRelative)
    await nodeFileSystemAdapter.rename(source, destination)
    expect(await executeFileOperation(roots(), payload)).toMatchObject({ outcome: 'failed', errorCode: 'source_evidence_missing' })
    await nodeFileSystemAdapter.rename(destination, source)
    await mkdir(destination)
    await writeFile(join(destination, 'other.txt'), 'another-workspace')
    expect(await executeFileOperation(roots(), payload)).toMatchObject({ outcome: 'failed', errorCode: 'manual_drift_detected' })
    expect((await buildWorkspaceManifest(nodeFileSystemAdapter, sourceRoot, sourceRelative)).manifestHash).toBe(original.manifestHash)
    expect(await readFile(join(destination, 'other.txt'), 'utf8')).toBe('another-workspace')
  })

  it('recovers only the recorded operation and rejects a changed destination', async () => {
    const payload = applyPayload()
    expect((await executeFileOperation(roots(), payload)).outcome).toBe('verified')
    expect(await executeFileOperation(roots(), payload)).toMatchObject({ outcome: 'verified', fileOperation: { safeOutcomeCode: 'recovered_after_rename' } })
    expect(await executeFileOperation(roots(), { ...payload, operationId: '01900000-0000-7000-8000-000000000099' })).toMatchObject({ outcome: 'failed', errorCode: 'source_evidence_missing' })
    await writeFile(join(sourceRoot, payload.destination.relativePath, 'unrelated.txt'), 'unrelated')
    expect(await executeFileOperation(roots(), payload)).toMatchObject({ outcome: 'failed', errorCode: 'source_evidence_missing' })
  })

  it('does not publish a staged copy after ownership is lost during copying', async () => {
    const controller = new AbortController()
    const payload = applyPayload({ strategy: 'staged_copy', destination: { storageRootKey: 'destination-root', relativePath: 'target' } })
    const fs: FileSystemAdapter = {
      ...nodeFileSystemAdapter,
      async copyFileStreaming(source, destination, signal) {
        await nodeFileSystemAdapter.copyFileStreaming(source, destination, signal)
        controller.abort(new Error('job_lease_lost'))
      },
    }
    await executeFileOperation(roots(), payload, fs, { signal: controller.signal, check: () => controller.signal.throwIfAborted() })
    await expect(access(join(destinationRoot, 'target'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(sourceRoot, sourceRelative, 'not.txt'), 'utf8')).toBe('sentetik-not')
  })

  it('D4 fail-closed: kaynak kök erişilemezken HİÇBİR fiziksel adım denemez', async () => {
    await rm(sourceRoot, { recursive: true, force: true })
    const result = await executeFileOperation(roots(), applyPayload())
    expect(result).toEqual({ outcome: 'failed', errorCode: 'storage_unavailable' })
  })

  it('D4 fail-closed: hedef kök erişilemezken HİÇBİR fiziksel adım denemez', async () => {
    const payload = applyPayload({ destination: { storageRootKey: 'destination-root', relativePath: '34ABC123-YENI' } })
    await rm(destinationRoot, { recursive: true, force: true })
    const result = await executeFileOperation(roots(), payload)
    expect(result).toEqual({ outcome: 'failed', errorCode: 'storage_unavailable' })
    // Kaynak DOKUNULMADAN kalır: kısmi taşıma denemesi hiç başlamadı.
    await expect(access(join(sourceRoot, ...sourceRelative.split('/')))).resolves.toBeUndefined()
  })

  it('D4 fail-closed: cleanup işi de kaynak kök erişilemezken denemez', async () => {
    const cleanupPayload = {
      kind: 'file_operation_cleanup' as const,
      operationId: '01900000-0000-7000-8000-000000000020',
      source: { storageRootKey: 'source-root', relativePath: sourceRelative },
      destination: { storageRootKey: 'source-root', relativePath: '2026/Temmuz 2026/34ABC123-YENI' },
      manifestHash: 'irrelevant',
      fileCount: 2,
      directoryCount: 2,
      totalBytes: 10,
    }
    await rm(sourceRoot, { recursive: true, force: true })
    const result = await executeFileOperation(roots(), cleanupPayload as never)
    expect(result).toEqual({ outcome: 'failed', errorCode: 'storage_unavailable' })
  })

  it('same-volume atomik rename uygular, manifesti doğrular ve kaynağı bırakmaz', async () => {
    const payload = applyPayload()
    const result = await executeFileOperation(roots(), payload)
    expect(result).toMatchObject({ outcome: 'verified', fileOperation: { phase: 'destination_verified', strategy: 'atomic_rename', fileCount: 2 } })
    await expect(access(join(sourceRoot, ...sourceRelative.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(sourceRoot, '2026', 'Temmuz 2026', '34ABC123-YENI', 'EVRAK', 'ruhsat.txt'), 'utf8')).toBe('sentetik-ruhsat')
  })

  it('case-only Windows rename için operation-specific güvenli geçici ad kullanır', async () => {
    const payload = applyPayload({
      operationType: 'rename_case_workspace',
      destination: { storageRootKey: 'source-root', relativePath: '2026/Temmuz 2026/34abc123' },
    })
    const result = await executeFileOperation(roots(), payload)
    expect(result).toMatchObject({ outcome: 'verified', fileOperation: { strategy: 'atomic_rename' } })
    expect((await lstat(join(sourceRoot, '2026', 'Temmuz 2026', '34abc123'))).isDirectory()).toBe(true)
    await expect(access(join(sourceRoot, '2026', 'Temmuz 2026', '.hasarbotu-rename-01900000-0000-7000-8000-000000000020'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('mevcut hedefin üzerine yazmaz veya merge yapmaz; D4 manuel drift olarak işaretler', async () => {
    await mkdir(join(sourceRoot, '2026', 'Temmuz 2026', '34ABC123-YENI'), { recursive: true })
    await writeFile(join(sourceRoot, '2026', 'Temmuz 2026', '34ABC123-YENI', 'koru.txt'), 'koru')
    expect(await executeFileOperation(roots(), applyPayload())).toEqual({
      outcome: 'failed',
      errorCode: 'manual_drift_detected',
      fileOperation: { phase: 'manual_recovery_required', strategy: 'atomic_rename', safeOutcomeCode: 'manual_drift_detected' },
    })
    expect(await readFile(join(sourceRoot, '2026', 'Temmuz 2026', '34ABC123-YENI', 'koru.txt'), 'utf8')).toBe('koru')
    // Kaynak da BIRAKILIR: ne hedef ne kaynak silinir/taşınır; kullanıcı kararına bırakılır.
    await expect(access(join(sourceRoot, ...sourceRelative.split('/')))).resolves.toBeUndefined()
  })

  it('mevcut hedefin içeriği kaynakla EŞLEŞİYORSA (atomic_rename) idempotent olarak kabul eder', async () => {
    // Bu, agent'ın önceki başarılı ama ack'lenmemiş denemesini VEYA kullanıcının
    // Explorer ile aynı sonucu üreten bir taşımasını temsil eder (D4).
    await mkdir(join(sourceRoot, '2026', 'Temmuz 2026', '34ABC123-YENI', 'EVRAK'), { recursive: true })
    await writeFile(join(sourceRoot, '2026', 'Temmuz 2026', '34ABC123-YENI', 'EVRAK', 'ruhsat.txt'), 'sentetik-ruhsat')
    await writeFile(join(sourceRoot, '2026', 'Temmuz 2026', '34ABC123-YENI', 'not.txt'), 'sentetik-not')
    const result = await executeFileOperation(roots(), applyPayload())
    expect(result).toMatchObject({
      outcome: 'verified',
      fileOperation: { phase: 'destination_verified', strategy: 'atomic_rename', safeOutcomeCode: 'recovered_existing_destination' },
    })
    // Kaynak, hedef doğrulanmadan silinmez; ancak burada zaten hedefte durur —
    // fonksiyon kaynağı silmez (yalnız rename dener), bu yüzden kaynak kalır.
    await expect(access(join(sourceRoot, ...sourceRelative.split('/')))).resolves.toBeUndefined()
  })

  it.each(['../kaçış', 'C:/Windows', '//sunucu/paylaşım'])('%s hedefini reddeder', async (relativePath) => {
    const result = await executeFileOperation(roots(), applyPayload({
      destination: { storageRootKey: 'source-root', relativePath },
    }) as never)
    expect(result).toMatchObject({ outcome: 'failed', errorCode: 'unsafe_relative_path' })
  })

  it('symlink/junction kaynak bileşenini reddeder', async () => {
    const outside = join(base, 'outside')
    await mkdir(outside)
    const evrak = join(sourceRoot, ...sourceRelative.split('/'), 'EVRAK')
    await rm(evrak, { recursive: true })
    await symlink(outside, evrak, 'junction')
    const result = await executeFileOperation(roots(), applyPayload())
    expect(result).toMatchObject({ outcome: 'failed', errorCode: 'reparse_point_rejected' })
  })

  it('EXDEV enjeksiyonunda staged-copy kullanır ve kaynak doğrulanmadan silinmez', async () => {
    let firstRename = true
    const exdevAdapter: FileSystemAdapter = {
      ...nodeFileSystemAdapter,
      async rename(source, destination) {
        if (firstRename) {
          firstRename = false
          throw errno('EXDEV')
        }
        await nodeFileSystemAdapter.rename(source, destination)
      },
    }
    const result = await executeFileOperation(roots(), applyPayload(), exdevAdapter)
    expect(result).toMatchObject({ outcome: 'verified', fileOperation: { strategy: 'staged_copy', phase: 'destination_verified' } })
    await expect(access(join(sourceRoot, ...sourceRelative.split('/')))).resolves.toBeUndefined()
    await expect(access(join(sourceRoot, '2026', 'Temmuz 2026', '34ABC123-YENI'))).resolves.toBeUndefined()
  })

  it('cross-root staged-copy dosyaları streaming hash ile birebir doğrular', async () => {
    const payload = applyPayload({
      destination: { storageRootKey: 'destination-root', relativePath: '2026/KAPALI TEMMUZ 2026/34ABC123' },
      strategy: 'staged_copy',
    })
    const sourceManifest = await buildWorkspaceManifest(nodeFileSystemAdapter, sourceRoot, sourceRelative)
    const result = await executeFileOperation(roots(), payload)
    expect(result).toMatchObject({
      outcome: 'verified',
      fileOperation: { strategy: 'staged_copy', manifestHash: sourceManifest.manifestHash, totalBytes: sourceManifest.totalBytes },
    })
    const destinationManifest = await buildWorkspaceManifest(nodeFileSystemAdapter, destinationRoot, '2026/KAPALI TEMMUZ 2026/34ABC123')
    expect(destinationManifest.manifestHash).toBe(sourceManifest.manifestHash)
    await expect(access(join(sourceRoot, ...sourceRelative.split('/')))).resolves.toBeUndefined()
  })

  it('disk-full/kopya hatasında kaynak korunur ve başarı üretilmez', async () => {
    const adapter: FileSystemAdapter = {
      ...nodeFileSystemAdapter,
      copyFileStreaming: async () => { throw errno('ENOSPC') },
    }
    const result = await executeFileOperation(roots(), applyPayload({
      destination: { storageRootKey: 'destination-root', relativePath: '2026/KAPALI TEMMUZ 2026/34ABC123' },
      strategy: 'staged_copy',
    }), adapter)
    expect(result).toEqual({ outcome: 'failed', errorCode: 'disk_full' })
    await expect(access(join(sourceRoot, ...sourceRelative.split('/')))).resolves.toBeUndefined()
  })

  it('streaming kopya hash/size uyuşmazlığında publish veya kaynak silme yapmaz', async () => {
    const adapter: FileSystemAdapter = {
      ...nodeFileSystemAdapter,
      async copyFileStreaming(source, destination) {
        await nodeFileSystemAdapter.copyFileStreaming(source, destination)
        await appendFile(destination, 'bozuk-kopya')
      },
    }
    const destination = '2026/KAPALI TEMMUZ 2026/34ABC123'
    const result = await executeFileOperation(roots(), applyPayload({
      destination: { storageRootKey: 'destination-root', relativePath: destination },
      strategy: 'staged_copy',
    }), adapter)
    expect(result).toMatchObject({
      outcome: 'failed',
      errorCode: 'staging_manifest_mismatch',
      fileOperation: { phase: 'manual_recovery_required' },
    })
    await expect(access(join(sourceRoot, ...sourceRelative.split('/')))).resolves.toBeUndefined()
    await expect(access(join(destinationRoot, ...destination.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('kilitli rename güvenli retry hatası üretir ve kaynağı korur', async () => {
    // Injected EBUSY has no OS lock; real PowerShell probes are covered above.
    const diagnostics = vi.spyOn(windowsLockDiagnostics, 'diagnoseWindowsLocks').mockResolvedValue(undefined)
    const originalManifest = await buildWorkspaceManifest(nodeFileSystemAdapter, sourceRoot, sourceRelative)
    const adapter: FileSystemAdapter = {
      ...nodeFileSystemAdapter,
      rename: vi.fn(async () => { throw errno('EBUSY') }),
    }
    expect(await executeFileOperation(roots(), applyPayload(), adapter)).toEqual({ outcome: 'failed', errorCode: 'file_locked' })
    expect(adapter.rename).toHaveBeenCalledTimes(4)
    expect(diagnostics).toHaveBeenCalledTimes(4)
    expect(diagnostics).toHaveBeenCalledWith(join(sourceRoot, sourceRelative))
    expect((await buildWorkspaceManifest(nodeFileSystemAdapter, sourceRoot, sourceRelative)).manifestHash).toBe(originalManifest.manifestHash)
    await expect(access(join(sourceRoot, '2026', 'Temmuz 2026', '34ABC123-YENI'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('publish edilmiş doğru hedefi restart/retry sırasında idempotent recovery ile kabul eder', async () => {
    const payload = applyPayload({
      destination: { storageRootKey: 'destination-root', relativePath: '2026/KAPALI TEMMUZ 2026/34ABC123' },
      strategy: 'staged_copy',
    })
    const first = await executeFileOperation(roots(), payload)
    expect(first.outcome).toBe('verified')
    const replay = await executeFileOperation(roots(), payload)
    expect(replay).toMatchObject({ outcome: 'verified', fileOperation: { safeOutcomeCode: 'recovered_existing_destination' } })
  })

  it('retains the verified cleanup source in metadata storage and recovers an acknowledged retry', async () => {
    const payload = applyPayload({
      destination: { storageRootKey: 'destination-root', relativePath: '2026/KAPALI TEMMUZ 2026/34ABC123' },
      strategy: 'staged_copy',
    })
    const applied = await executeFileOperation(roots(), payload)
    if (applied.fileOperation?.manifestHash === undefined) throw new Error('manifest missing')
    const cleanupPayload = {
      kind: 'file_operation_cleanup' as const,
      operationId: payload.operationId,
      operationVersion: 3,
      source: payload.source,
      destination: payload.destination,
      manifestHash: applied.fileOperation.manifestHash,
      fileCount: applied.fileOperation.fileCount ?? 0,
      directoryCount: applied.fileOperation.directoryCount ?? 0,
      totalBytes: applied.fileOperation.totalBytes ?? 0,
    }
    const cleaned = await executeFileOperation(roots(), cleanupPayload)
    expect(cleaned).toMatchObject({ outcome: 'verified', fileOperation: { phase: 'cleanup_completed', safeOutcomeCode: 'source_retained_for_recovery' } })
    await expect(access(join(sourceRoot, ...sourceRelative.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
    const recovery = join(sourceRoot, '2026/Temmuz 2026/_HASARBOTU_OFFICE/cleanup', `${payload.operationId}-3`)
    expect(await readFile(join(recovery, 'not.txt'), 'utf8')).toBe('sentetik-not')
    expect(await executeFileOperation(roots(), cleanupPayload)).toEqual(cleaned)
    await writeFile(join(recovery, 'not.txt'), 'changed-after-cleanup')
    expect(await executeFileOperation(roots(), cleanupPayload)).toMatchObject({ outcome: 'failed', errorCode: 'source_changed_during_cleanup' })
    expect(await readFile(join(recovery, 'not.txt'), 'utf8')).toBe('changed-after-cleanup')
  })

  it('retries a locked cleanup rename while preserving both trees', async () => {
    vi.spyOn(windowsLockDiagnostics, 'diagnoseWindowsLocks').mockResolvedValue(undefined)
    const payload = applyPayload({
      destination: { storageRootKey: 'destination-root', relativePath: '2026/KAPALI TEMMUZ 2026/34ABC123' },
      strategy: 'staged_copy',
    })
    const applied = await executeFileOperation(roots(), payload)
    const summary = applied.fileOperation
    if (summary?.manifestHash === undefined) throw new Error('manifest missing')
    const cleanupPayload = {
      kind: 'file_operation_cleanup' as const,
      operationId: payload.operationId,
      operationVersion: 3,
      source: payload.source,
      destination: payload.destination,
      manifestHash: summary.manifestHash,
      fileCount: summary.fileCount ?? 0,
      directoryCount: summary.directoryCount ?? 0,
      totalBytes: summary.totalBytes ?? 0,
    }
    let blocked = true
    const adapter: FileSystemAdapter = {
      ...nodeFileSystemAdapter,
      async rename(source, destination) {
        if (blocked) {
          blocked = false
          throw errno('EBUSY')
        }
        await nodeFileSystemAdapter.rename(source, destination)
      },
    }
    expect(await executeFileOperation(roots(), cleanupPayload, adapter)).toMatchObject({ outcome: 'verified', fileOperation: { phase: 'cleanup_completed' } })
    await expect(access(join(sourceRoot, ...sourceRelative.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await executeFileOperation(roots(), cleanupPayload)).outcome).toBe('verified')
  })

  it('preserves every source file when a cleanup rename succeeds before its acknowledgement fails', async () => {
    const payload = applyPayload({
      destination: { storageRootKey: 'destination-root', relativePath: '2026/KAPALI TEMMUZ 2026/34ABC123' },
      strategy: 'staged_copy',
    })
    const applied = await executeFileOperation(roots(), payload)
    const summary = applied.fileOperation
    if (summary?.manifestHash === undefined) throw new Error('manifest missing')
    const cleanupPayload = {
      kind: 'file_operation_cleanup' as const,
      operationId: payload.operationId,
      operationVersion: 3,
      source: payload.source,
      destination: payload.destination,
      manifestHash: summary.manifestHash,
      fileCount: summary.fileCount ?? 0,
      directoryCount: summary.directoryCount ?? 0,
      totalBytes: summary.totalBytes ?? 0,
    }
    const adapter: FileSystemAdapter = {
      ...nodeFileSystemAdapter,
      async rename(source, destination) {
        await nodeFileSystemAdapter.rename(source, destination)
        throw errno('EACCES')
      },
    }
    const result = await executeFileOperation(roots(), cleanupPayload, adapter)
    expect(result).toMatchObject({
      outcome: 'failed',
      errorCode: 'cleanup_recovery_interrupted',
      fileOperation: { phase: 'manual_recovery_required' },
    })
    await expect(access(join(destinationRoot, ...payload.destination.relativePath.split('/')))).resolves.toBeUndefined()
    await expect(access(join(sourceRoot, ...sourceRelative.split('/')))).rejects.toMatchObject({ code: 'ENOENT' })
    const recovery = join(sourceRoot, '2026/Temmuz 2026/_HASARBOTU_OFFICE/cleanup', `${payload.operationId}-3`)
    expect(await readFile(join(recovery, 'not.txt'), 'utf8')).toBe('sentetik-not')
    expect(await readFile(join(recovery, 'EVRAK/ruhsat.txt'), 'utf8')).toBe('sentetik-ruhsat')
    expect((await executeFileOperation(roots(), cleanupPayload)).outcome).toBe('verified')
  })

  it('kaynak apply sonrası değişmişse cleanup yapmaz ve insan incelemesi ister', async () => {
    const payload = applyPayload({
      destination: { storageRootKey: 'destination-root', relativePath: '2026/KAPALI TEMMUZ 2026/34ABC123' },
      strategy: 'staged_copy',
    })
    const applied = await executeFileOperation(roots(), payload)
    const summary = applied.fileOperation
    if (summary?.manifestHash === undefined) throw new Error('manifest missing')
    await writeFile(join(sourceRoot, ...sourceRelative.split('/'), 'sonradan.txt'), 'değişti')
    const cleanup = await executeFileOperation(roots(), {
      kind: 'file_operation_cleanup',
      operationId: payload.operationId,
      operationVersion: 3,
      source: payload.source,
      destination: payload.destination,
      manifestHash: summary.manifestHash,
      fileCount: summary.fileCount ?? 0,
      directoryCount: summary.directoryCount ?? 0,
      totalBytes: summary.totalBytes ?? 0,
    })
    expect(cleanup).toMatchObject({
      outcome: 'failed',
      errorCode: 'source_changed_before_cleanup',
      fileOperation: { phase: 'manual_recovery_required' },
    })
    await expect(access(join(sourceRoot, ...sourceRelative.split('/'), 'sonradan.txt'))).resolves.toBeUndefined()
  })

  it('retains a concurrent source edit made after its cleanup manifest was hashed', async () => {
    const payload = applyPayload({
      destination: { storageRootKey: 'destination-root', relativePath: '2026/KAPALI TEMMUZ 2026/34ABC123' },
      strategy: 'staged_copy',
    })
    const applied = await executeFileOperation(roots(), payload)
    const summary = applied.fileOperation
    if (summary?.manifestHash === undefined) throw new Error('manifest missing')
    const sourceFile = join(sourceRoot, sourceRelative, 'not.txt')
    const recoveryRelative = `2026/Temmuz 2026/_HASARBOTU_OFFICE/cleanup/${payload.operationId}-3`
    let edited = false
    const adapter: FileSystemAdapter = {
      ...nodeFileSystemAdapter,
      async hashFile(path) {
        const result = await nodeFileSystemAdapter.hashFile(path)
        if (path === sourceFile && !edited) {
          edited = true
          await writeFile(path, 'concurrent-user-update')
        }
        return result
      },
    }
    const result = await executeFileOperation(roots(), {
      kind: 'file_operation_cleanup', operationId: payload.operationId, operationVersion: 3,
      source: payload.source, destination: payload.destination,
      manifestHash: summary.manifestHash, fileCount: summary.fileCount ?? 0,
      directoryCount: summary.directoryCount ?? 0, totalBytes: summary.totalBytes ?? 0,
    }, adapter)
    expect(edited).toBe(true)
    expect(result).toMatchObject({ outcome: 'failed', errorCode: 'source_changed_during_cleanup', fileOperation: { phase: 'manual_recovery_required' } })
    expect(await readFile(join(sourceRoot, recoveryRelative, 'not.txt'), 'utf8')).toBe('concurrent-user-update')
    expect(await readFile(join(destinationRoot, payload.destination.relativePath, 'not.txt'), 'utf8')).toBe('sentetik-not')
  })
})
