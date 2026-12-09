import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, type Dirent, type Stats } from 'node:fs'
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rmdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setTimeout as wait } from 'node:timers/promises'
import type {
  FileOperationResult,
  FileLockInfo,
  FileOperationStrategy,
  JobPayload,
} from '@hasarbotu/contracts'
import { parseRelativePath } from '@hasarbotu/domain'
import { isUnderRoot, PathSafetyError, resolveUnderRoot } from './path-resolver.js'
import { streamSha256 } from './verifier.js'
import { probeRootHealth, STORAGE_UNAVAILABLE_ERROR_CODE } from './root-health.js'
import { diagnoseWindowsLocks, releaseWindowsDocumentLocks } from './windows-lock-diagnostics.js'

type ApplyPayload = Extract<JobPayload, { readonly kind: 'file_operation' }>
type CleanupPayload = Extract<JobPayload, { readonly kind: 'file_operation_cleanup' }>

export interface WorkspaceManifestEntry {
  readonly relativePath: string
  readonly type: 'file' | 'directory'
  readonly byteSize: number
  readonly sha256: string | null
}

export interface WorkspaceManifest {
  readonly manifestHash: string
  readonly fileCount: number
  readonly directoryCount: number
  readonly totalBytes: number
  readonly latestModifiedMs: number
  /** Yalnız Agent process belleğinde kullanılır; API/DB/audit'e gönderilmez. */
  readonly entries: readonly WorkspaceManifestEntry[]
}

export interface FileSystemAdapter {
  lstat(path: string): Promise<Stats>
  realpath(path: string): Promise<string>
  readdir(path: string): Promise<Dirent[]>
  mkdir(path: string): Promise<void>
  rename(source: string, destination: string): Promise<void>
  unlink(path: string): Promise<void>
  rmdir(path: string): Promise<void>
  hashFile(path: string): Promise<{ hash: string; size: number }>
  copyFileStreaming(source: string, destination: string, signal?: AbortSignal): Promise<void>
  readText(path: string): Promise<string>
  writeEvidence(path: string, content: string): Promise<void>
}

export const nodeFileSystemAdapter: FileSystemAdapter = {
  lstat,
  realpath,
  readdir: (path) => readdir(path, { withFileTypes: true }),
  mkdir,
  rename,
  unlink,
  rmdir,
  hashFile: streamSha256,
  readText: path => readFile(path, 'utf8'),
  async writeEvidence(path, content) {
    const file = await open(path, 'wx', 0o600)
    try { await file.writeFile(content, 'utf8'); await file.sync() } finally { await file.close() }
  },
  async copyFileStreaming(source, destination, signal) {
    await pipeline(createReadStream(source), createWriteStream(destination, { flags: 'wx' }), { signal })
  },
}

export interface FileOperationExecutionResult {
  readonly outcome: 'verified' | 'missing' | 'failed'
  readonly errorCode?: string
  readonly fileLock?: FileLockInfo
  readonly fileOperation?: FileOperationResult
  readonly observedHash?: undefined
  readonly observedSize?: undefined
}

function errno(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code
}

function safeFailureCode(error: unknown, fallback: string): string {
  if (error instanceof PathSafetyError) return error.code
  switch (errno(error)) {
    case 'ENOENT': return 'source_missing'
    case 'EEXIST':
    case 'ENOTEMPTY': return 'destination_exists'
    case 'EACCES':
    case 'EPERM': return 'access_denied'
    case 'EBUSY': return 'file_locked'
    case 'ENOSPC': return 'disk_full'
    default: return fallback
  }
}

async function pathKind(fs: FileSystemAdapter, path: string): Promise<'missing' | 'directory' | 'unsafe'> {
  try {
    const metadata = await fs.lstat(path)
    if (metadata.isSymbolicLink()) return 'unsafe'
    return metadata.isDirectory() ? 'directory' : 'unsafe'
  } catch (error) {
    if (errno(error) === 'ENOENT') return 'missing'
    throw error
  }
}

async function assertOrdinaryDirectory(
  fs: FileSystemAdapter,
  rootReal: string,
  candidate: string,
): Promise<Stats> {
  const metadata = await fs.lstat(candidate)
  if (metadata.isSymbolicLink()) throw new PathSafetyError('reparse_point_rejected', 'reparse point is not allowed')
  if (!metadata.isDirectory()) throw new PathSafetyError('not_a_directory', 'directory expected')
  const resolved = await fs.realpath(candidate)
  if (!isUnderRoot(rootReal, resolved)) throw new PathSafetyError('root_escape', 'real path escapes root')
  return metadata
}

/**
 * D4 fail-closed: taşıma/kopyalama BAŞLAMADAN ÖNCE ilgili köklerin (kaynak ve
 * hedef; farklıysa ikisi) GERÇEKTEN erişilebilir olduğu doğrulanır. Aksi
 * hâlde yarım taşıma/kopya riski baştan kesilir. Hata kodu her zaman
 * `storage_unavailable`dır.
 */
async function probeRequiredRoots(...rootsAbsolute: readonly string[]): Promise<string | undefined> {
  const unique = [...new Set(rootsAbsolute)]
  for (const rootAbsolute of unique) {
    const health = await probeRootHealth(rootAbsolute)
    if (!health.ok) return STORAGE_UNAVAILABLE_ERROR_CODE
  }
  return undefined
}

async function rootContext(fs: FileSystemAdapter, rootAbsolute: string): Promise<{ rootReal: string }> {
  const metadata = await fs.lstat(rootAbsolute)
  if (metadata.isSymbolicLink()) throw new PathSafetyError('root_reparse_point_rejected', 'root reparse point is not allowed')
  if (!metadata.isDirectory()) throw new PathSafetyError('root_not_a_directory', 'root directory expected')
  return { rootReal: await fs.realpath(rootAbsolute) }
}

function compareNames(left: Dirent, right: Dirent): number {
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0
}

/**
 * Kaynak ağacın deterministik, içerik-özetli manifestini üretir. Dosyalar
 * streaming SHA-256 ile okunur. Tam entry listesi process belleğinde kalır;
 * yalnız hash ve sayaçlar dış protokole çıkar.
 */
export async function buildWorkspaceManifest(
  fs: FileSystemAdapter,
  rootAbsolute: string,
  relativePath: string,
): Promise<WorkspaceManifest> {
  const { rootReal } = await rootContext(fs, rootAbsolute)
  const workspaceAbsolute = resolveUnderRoot(rootAbsolute, relativePath)
  const entries: WorkspaceManifestEntry[] = []
  let latestModifiedMs = 0

  async function visit(absolutePath: string, entryPath: string): Promise<void> {
    const metadata = await fs.lstat(absolutePath)
    if (metadata.isSymbolicLink()) throw new PathSafetyError('reparse_point_rejected', 'manifest contains reparse point')
    const resolved = await fs.realpath(absolutePath)
    if (!isUnderRoot(rootReal, resolved)) throw new PathSafetyError('root_escape', 'manifest entry escapes root')
    latestModifiedMs = Math.max(latestModifiedMs, metadata.mtimeMs)

    if (metadata.isDirectory()) {
      entries.push({ relativePath: entryPath, type: 'directory', byteSize: 0, sha256: null })
      const children = (await fs.readdir(absolutePath)).sort(compareNames)
      for (const child of children) {
        const childPath = entryPath.length === 0 ? child.name : `${entryPath}/${child.name}`
        if (!parseRelativePath(childPath).ok) throw new PathSafetyError('unsafe_source_entry', 'unsafe manifest entry')
        await visit(join(absolutePath, child.name), childPath)
      }
      return
    }
    if (!metadata.isFile()) throw new PathSafetyError('unsupported_source_entry', 'unsupported filesystem entry')
    const observed = await fs.hashFile(absolutePath)
    entries.push({ relativePath: entryPath, type: 'file', byteSize: observed.size, sha256: observed.hash })
  }

  await visit(workspaceAbsolute, '')
  const canonical = entries.map((entry) => JSON.stringify(entry)).join('\n')
  return {
    manifestHash: createHash('sha256').update(canonical).digest('hex'),
    fileCount: entries.filter((entry) => entry.type === 'file').length,
    directoryCount: entries.filter((entry) => entry.type === 'directory').length,
    totalBytes: entries.reduce((sum, entry) => sum + entry.byteSize, 0),
    latestModifiedMs,
    entries,
  }
}

function sameManifest(left: WorkspaceManifest, right: WorkspaceManifest): boolean {
  return left.manifestHash === right.manifestHash
    && left.fileCount === right.fileCount
    && left.directoryCount === right.directoryCount
    && left.totalBytes === right.totalBytes
}

function operationEvidence(payload: ApplyPayload, manifest: WorkspaceManifest): string {
  return JSON.stringify({
    operationId: payload.operationId, operationVersion: payload.operationVersion,
    source: payload.source, destination: payload.destination,
    manifestHash: manifest.manifestHash, fileCount: manifest.fileCount,
    directoryCount: manifest.directoryCount, totalBytes: manifest.totalBytes,
  })
}

function evidenceRelativePath(payload: ApplyPayload): string {
  return `.hasarbotu-operations/${payload.operationId}-${payload.operationVersion}.json`
}

async function matchesEvidence(fs: FileSystemAdapter, root: string, payload: ApplyPayload, manifest: WorkspaceManifest): Promise<boolean> {
  const path = resolveUnderRoot(root, evidenceRelativePath(payload))
  try {
    await assertOrdinaryDirectory(fs, (await rootContext(fs, root)).rootReal, join(path, '..'))
    const metadata = await fs.lstat(path)
    if (metadata.isSymbolicLink() || !metadata.isFile()) return false
    return await fs.readText(path) === operationEvidence(payload, manifest)
  } catch (error) {
    if (errno(error) === 'ENOENT') return false
    throw error
  }
}

async function persistEvidence(fs: FileSystemAdapter, root: string, payload: ApplyPayload, manifest: WorkspaceManifest): Promise<boolean> {
  const relativePath = evidenceRelativePath(payload)
  await ensureParentChain(fs, root, (await rootContext(fs, root)).rootReal, relativePath)
  try {
    await fs.writeEvidence(resolveUnderRoot(root, relativePath), operationEvidence(payload, manifest))
    return true
  } catch (error) {
    if (errno(error) !== 'EEXIST') throw error
    return matchesEvidence(fs, root, payload, manifest)
  }
}

function manifestResult(
  phase: 'destination_verified' | 'cleanup_completed',
  strategy: FileOperationStrategy,
  manifest: WorkspaceManifest,
  safeOutcomeCode?: string,
): FileOperationExecutionResult {
  return {
    outcome: 'verified',
    fileOperation: {
      phase,
      strategy,
      manifestHash: manifest.manifestHash,
      fileCount: manifest.fileCount,
      directoryCount: manifest.directoryCount,
      totalBytes: manifest.totalBytes,
      ...(safeOutcomeCode === undefined ? {} : { safeOutcomeCode }),
    },
  }
}

function manualRecovery(strategy: FileOperationStrategy, code: string): FileOperationExecutionResult {
  return {
    outcome: 'failed',
    errorCode: code,
    fileOperation: { phase: 'manual_recovery_required', strategy, safeOutcomeCode: code },
  }
}

async function ensureParentChain(
  fs: FileSystemAdapter,
  rootAbsolute: string,
  rootReal: string,
  relativePath: string,
): Promise<void> {
  const segments = relativePath.split('/')
  segments.pop()
  if (segments.length === 0) return
  let current = rootAbsolute
  for (const segment of segments) {
    current = join(current, segment)
    try {
      await assertOrdinaryDirectory(fs, rootReal, current)
    } catch (error) {
      if (errno(error) !== 'ENOENT') throw error
      await fs.mkdir(current)
      await assertOrdinaryDirectory(fs, rootReal, current)
    }
  }
}

async function copyManifestTree(
  fs: FileSystemAdapter,
  sourceAbsolute: string,
  stagingAbsolute: string,
  manifest: WorkspaceManifest,
): Promise<void> {
  await fs.mkdir(stagingAbsolute)
  for (const entry of manifest.entries) {
    if (entry.relativePath.length === 0) continue
    const source = join(sourceAbsolute, ...entry.relativePath.split('/'))
    const destination = join(stagingAbsolute, ...entry.relativePath.split('/'))
    if (entry.type === 'directory') await fs.mkdir(destination)
    else await fs.copyFileStreaming(source, destination)
  }
}

async function stagedCopy(
  fs: FileSystemAdapter,
  sourceRoot: string,
  destinationRoot: string,
  payload: ApplyPayload,
  sourceManifest: WorkspaceManifest,
): Promise<FileOperationExecutionResult> {
  const destinationContext = await rootContext(fs, destinationRoot)
  const sourceAbsolute = resolveUnderRoot(sourceRoot, payload.source.relativePath)
  const destinationAbsolute = resolveUnderRoot(destinationRoot, payload.destination.relativePath)
  const stagingAbsolute = resolveUnderRoot(destinationRoot, payload.stagingRelativePath)
  await ensureParentChain(fs, destinationRoot, destinationContext.rootReal, payload.destination.relativePath)
  await ensureParentChain(fs, destinationRoot, destinationContext.rootReal, payload.stagingRelativePath)

  const destinationKind = await pathKind(fs, destinationAbsolute)
  const stagingKind = await pathKind(fs, stagingAbsolute)
  if (destinationKind === 'unsafe' || stagingKind === 'unsafe') return manualRecovery('staged_copy', 'unexpected_filesystem_entry')
  if (destinationKind === 'directory') {
    if (stagingKind !== 'missing') return manualRecovery('staged_copy', 'ambiguous_filesystem_state')
    const destinationManifest = await buildWorkspaceManifest(fs, destinationRoot, payload.destination.relativePath)
    return sameManifest(sourceManifest, destinationManifest)
      ? manifestResult('destination_verified', 'staged_copy', destinationManifest, 'recovered_existing_destination')
      : manualRecovery('staged_copy', 'destination_manifest_mismatch')
  }

  if (stagingKind === 'missing') {
    await copyManifestTree(fs, sourceAbsolute, stagingAbsolute, sourceManifest)
  }
  const stagingManifest = await buildWorkspaceManifest(fs, destinationRoot, payload.stagingRelativePath)
  if (!sameManifest(sourceManifest, stagingManifest)) return manualRecovery('staged_copy', 'staging_manifest_mismatch')

  try {
    await fs.rename(stagingAbsolute, destinationAbsolute)
  } catch (error) {
    const destinationAfter = await pathKind(fs, destinationAbsolute)
    const stagingAfter = await pathKind(fs, stagingAbsolute)
    if (destinationAfter === 'directory' && stagingAfter === 'missing') {
      const recovered = await buildWorkspaceManifest(fs, destinationRoot, payload.destination.relativePath)
      return sameManifest(sourceManifest, recovered)
        ? manifestResult('destination_verified', 'staged_copy', recovered, 'recovered_after_publish')
        : manualRecovery('staged_copy', 'destination_manifest_mismatch')
    }
    return manualRecovery('staged_copy', safeFailureCode(error, 'publish_failed'))
  }

  const destinationManifest = await buildWorkspaceManifest(fs, destinationRoot, payload.destination.relativePath)
  return sameManifest(sourceManifest, destinationManifest)
    ? manifestResult('destination_verified', 'staged_copy', destinationManifest)
    : manualRecovery('staged_copy', 'destination_manifest_mismatch')
}

async function applyOperation(
  roots: Readonly<Record<string, string>>,
  payload: ApplyPayload,
  fs: FileSystemAdapter,
): Promise<FileOperationExecutionResult> {
  const sourceRoot = roots[payload.source.storageRootKey]
  const destinationRoot = roots[payload.destination.storageRootKey]
  if (sourceRoot === undefined || destinationRoot === undefined) return { outcome: 'failed', errorCode: 'unknown_root_mapping' }
  const unavailable = await probeRequiredRoots(sourceRoot, destinationRoot)
  if (unavailable !== undefined) return { outcome: 'failed', errorCode: unavailable }
  try {
    await rootContext(fs, sourceRoot)
    await rootContext(fs, destinationRoot)
    const sourceAbsolute = resolveUnderRoot(sourceRoot, payload.source.relativePath)
    const destinationAbsolute = resolveUnderRoot(destinationRoot, payload.destination.relativePath)
    const caseOnlyLogicalRename = payload.source.storageRootKey === payload.destination.storageRootKey
      && payload.source.relativePath !== payload.destination.relativePath
      && payload.source.relativePath.toLocaleLowerCase('tr-TR') === payload.destination.relativePath.toLocaleLowerCase('tr-TR')
    const sourceKind = await pathKind(fs, sourceAbsolute)
    const destinationKind = await pathKind(fs, destinationAbsolute)
    if (sourceKind === 'unsafe' || destinationKind === 'unsafe') return manualRecovery(payload.strategy, 'unexpected_filesystem_entry')

    if (sourceKind === 'missing') {
      if (destinationKind === 'directory' && payload.strategy === 'atomic_rename') {
        const recovered = await buildWorkspaceManifest(fs, destinationRoot, payload.destination.relativePath)
        return await matchesEvidence(fs, destinationRoot, payload, recovered)
          ? manifestResult('destination_verified', 'atomic_rename', recovered, 'recovered_after_rename')
          : manualRecovery('atomic_rename', 'source_evidence_missing')
      }
      return payload.strategy === 'staged_copy' && destinationKind === 'directory'
        ? manualRecovery('staged_copy', 'source_missing_after_copy')
        : { outcome: 'missing', errorCode: 'source_missing' }
    }
    if (destinationKind === 'directory' && !caseOnlyLogicalRename) {
      // D4 manuel drift tespiti: hedef, agent bu işi HENÜZ hiç denemeden ÖNCE
      // zaten var. İçerik kaynakla EŞLEŞİYORSA muhtemelen bir önceki agent
      // denemesi ya da kullanıcının Explorer ile yaptığı taşıma sonucu doğru
      // yerdedir — staged_copy ile ZATEN aynı biçimde ele alınan
      // `recovered_existing_destination` yoluna girer. EŞLEŞMİYORSA kaynak
      // BIRAKILIR (silinmez/taşınmaz) ve `manual_drift_detected` ile MANUEL
      // inceleme istenir; önceden burası atomic_rename için yalnız genel,
      // yanlış biçimde YENİDEN DENENEBİLİR sayılan `destination_exists`
      // döndürüyordu.
      const sourceManifest = await buildWorkspaceManifest(fs, sourceRoot, payload.source.relativePath)
      const destinationManifest = await buildWorkspaceManifest(fs, destinationRoot, payload.destination.relativePath)
      if (sameManifest(sourceManifest, destinationManifest)) {
        if (payload.releaseBlockingDocuments && payload.strategy === 'atomic_rename' && sourceAbsolute !== destinationAbsolute) {
          return manualRecovery('atomic_rename', 'destination_exists')
        }
        return manifestResult('destination_verified', payload.strategy, destinationManifest, 'recovered_existing_destination')
      }
      return payload.strategy === 'staged_copy'
        ? manualRecovery('staged_copy', 'destination_manifest_mismatch')
        : manualRecovery('atomic_rename', 'manual_drift_detected')
    }

    const sourceManifest = await buildWorkspaceManifest(fs, sourceRoot, payload.source.relativePath)
    const plannedAtMs = Date.parse(payload.plannedAt)
    if (Number.isFinite(plannedAtMs) && sourceManifest.latestModifiedMs > plannedAtMs + 2_000) {
      return { outcome: 'failed', errorCode: 'source_changed_since_plan' }
    }
    if (payload.strategy === 'staged_copy') {
      return await stagedCopy(fs, sourceRoot, destinationRoot, payload, sourceManifest)
    }

    await ensureParentChain(fs, destinationRoot, (await rootContext(fs, destinationRoot)).rootReal, payload.destination.relativePath)
    if (!(await persistEvidence(fs, destinationRoot, payload, sourceManifest))) return manualRecovery('atomic_rename', 'source_evidence_mismatch')
    try {
      if (caseOnlyLogicalRename) {
        const temporaryAbsolute = resolveUnderRoot(sourceRoot, payload.temporaryRelativePath)
        if (await pathKind(fs, temporaryAbsolute) !== 'missing') return manualRecovery('atomic_rename', 'temporary_destination_exists')
        await fs.rename(sourceAbsolute, temporaryAbsolute)
        try {
          await fs.rename(temporaryAbsolute, destinationAbsolute)
        } catch (error) {
          return manualRecovery('atomic_rename', safeFailureCode(error, 'case_only_rename_interrupted'))
        }
      } else {
        await fs.rename(sourceAbsolute, destinationAbsolute)
      }
    } catch (error) {
      if (errno(error) === 'EXDEV') return await stagedCopy(fs, sourceRoot, destinationRoot, payload, sourceManifest)
      return { outcome: 'failed', errorCode: safeFailureCode(error, 'rename_failed') }
    }
    const destinationManifest = await buildWorkspaceManifest(fs, destinationRoot, payload.destination.relativePath)
    return sameManifest(sourceManifest, destinationManifest)
      ? manifestResult('destination_verified', 'atomic_rename', destinationManifest)
      : manualRecovery('atomic_rename', 'destination_manifest_mismatch')
  } catch (error) {
    return { outcome: 'failed', errorCode: safeFailureCode(error, 'file_operation_apply_failed') }
  }
}

async function cleanupOperation(
  roots: Readonly<Record<string, string>>,
  payload: CleanupPayload,
  fs: FileSystemAdapter,
): Promise<FileOperationExecutionResult> {
  const sourceRoot = roots[payload.source.storageRootKey]
  const destinationRoot = roots[payload.destination.storageRootKey]
  if (sourceRoot === undefined || destinationRoot === undefined) return { outcome: 'failed', errorCode: 'unknown_root_mapping' }
  const unavailable = await probeRequiredRoots(sourceRoot, destinationRoot)
  if (unavailable !== undefined) return { outcome: 'failed', errorCode: unavailable }
  try {
    const destinationManifest = await buildWorkspaceManifest(fs, destinationRoot, payload.destination.relativePath)
    if (destinationManifest.manifestHash !== payload.manifestHash
      || destinationManifest.fileCount !== payload.fileCount
      || destinationManifest.directoryCount !== payload.directoryCount
      || destinationManifest.totalBytes !== payload.totalBytes) {
      return manualRecovery('staged_copy', 'destination_manifest_mismatch')
    }

    const sourceAbsolute = resolveUnderRoot(sourceRoot, payload.source.relativePath)
    // Keep the old tree in the scanner-excluded metadata namespace. Hashing
    // followed by unlink cannot protect an edit made between those operations.
    const recoveryRelativePath = [
      ...payload.source.relativePath.split('/').slice(0, -1),
      '_HASARBOTU_OFFICE', 'cleanup', `${payload.operationId}-${payload.operationVersion}`,
    ].join('/')
    const recoveryAbsolute = resolveUnderRoot(sourceRoot, recoveryRelativePath)
    const destinationAbsolute = resolveUnderRoot(destinationRoot, payload.destination.relativePath)
    if (isUnderRoot(sourceAbsolute, recoveryAbsolute) || isUnderRoot(destinationAbsolute, recoveryAbsolute)) {
      return manualRecovery('staged_copy', 'unsafe_cleanup_recovery_path')
    }
    const sourceKind = await pathKind(fs, sourceAbsolute)
    const recoveryKind = await pathKind(fs, recoveryAbsolute)
    if (recoveryKind === 'unsafe') return manualRecovery('staged_copy', 'unexpected_recovery_entry')
    if (sourceKind === 'missing') {
      if (recoveryKind === 'missing') return manifestResult('cleanup_completed', 'staged_copy', destinationManifest, 'cleanup_already_complete')
      const recovered = await buildWorkspaceManifest(fs, sourceRoot, recoveryRelativePath)
      return sameManifest(recovered, destinationManifest)
        ? manifestResult('cleanup_completed', 'staged_copy', destinationManifest, 'source_retained_for_recovery')
        : manualRecovery('staged_copy', 'source_changed_during_cleanup')
    }
    if (sourceKind === 'unsafe') return manualRecovery('staged_copy', 'unexpected_source_entry')
    if (recoveryKind !== 'missing') return manualRecovery('staged_copy', 'cleanup_recovery_destination_exists')
    const sourceManifest = await buildWorkspaceManifest(fs, sourceRoot, payload.source.relativePath)
    if (sourceManifest.manifestHash !== payload.manifestHash
      || sourceManifest.fileCount !== payload.fileCount
      || sourceManifest.directoryCount !== payload.directoryCount
      || sourceManifest.totalBytes !== payload.totalBytes) {
      return manualRecovery('staged_copy', 'source_changed_before_cleanup')
    }

    await ensureParentChain(fs, sourceRoot, (await rootContext(fs, sourceRoot)).rootReal, recoveryRelativePath)
    try {
      await fs.rename(sourceAbsolute, recoveryAbsolute)
    } catch (error) {
      return await pathKind(fs, recoveryAbsolute) === 'missing'
        ? { outcome: 'failed', errorCode: safeFailureCode(error, 'cleanup_failed') }
        : manualRecovery('staged_copy', 'cleanup_recovery_interrupted')
    }
    // Revalidate both trees after the atomic move. Never delete the retained
    // source: even an already-open writer may still be updating its contents.
    const retained = await buildWorkspaceManifest(fs, sourceRoot, recoveryRelativePath)
    if (!sameManifest(retained, destinationManifest)) return manualRecovery('staged_copy', 'source_changed_during_cleanup')
    const currentDestination = await buildWorkspaceManifest(fs, destinationRoot, payload.destination.relativePath)
    if (!sameManifest(currentDestination, destinationManifest)) return manualRecovery('staged_copy', 'destination_manifest_mismatch')
    if (await pathKind(fs, sourceAbsolute) !== 'missing') return manualRecovery('staged_copy', 'source_recreated_during_cleanup')
    return manifestResult('cleanup_completed', 'staged_copy', destinationManifest, 'source_retained_for_recovery')
  } catch (error) {
    return { outcome: 'failed', errorCode: safeFailureCode(error, 'cleanup_failed') }
  }
}

export async function executeFileOperation(
  roots: Readonly<Record<string, string>>,
  payload: ApplyPayload | CleanupPayload,
  fs: FileSystemAdapter = nodeFileSystemAdapter,
  ownership?: { readonly check: () => void; readonly signal: AbortSignal },
): Promise<FileOperationExecutionResult> {
  if (ownership !== undefined) {
    const original = fs
    const guard = async <T>(action: () => Promise<T>): Promise<T> => { ownership.check(); return action() }
    fs = {
      ...original,
      mkdir: path => guard(() => original.mkdir(path)),
      rename: (source, destination) => guard(() => original.rename(source, destination)),
      unlink: path => guard(() => original.unlink(path)),
      rmdir: path => guard(() => original.rmdir(path)),
      copyFileStreaming: (source, destination) => guard(() => original.copyFileStreaming(source, destination, ownership.signal)),
      writeEvidence: (path, content) => guard(() => original.writeEvidence(path, content)),
    }
    ownership.check()
  }
  // Re-enter the complete operation on retry: ownership, path safety, manifests
  // and persisted evidence are checked again before another physical mutation.
  const delays = [250, 750, 1500]
  let attemptedUnlock = false
  for (let attempt = 0; ; attempt++) {
    ownership?.check()
    const result = await (payload.kind === 'file_operation'
      ? applyOperation(roots, payload, fs)
      : cleanupOperation(roots, payload, fs))
    if (result.outcome !== 'failed' || result.fileOperation?.phase === 'manual_recovery_required'
      || !['file_locked', 'access_denied'].includes(result.errorCode ?? '')) return result
    const root = roots[payload.source.storageRootKey]
    if (root && payload.releaseBlockingDocuments && !attemptedUnlock && attempt < delays.length) {
      attemptedUnlock = true
      ownership?.check()
      if (await releaseWindowsDocumentLocks(root, payload.source.relativePath, ownership?.signal)) {
        await wait(delays[attempt], undefined, { signal: ownership?.signal })
        continue
      }
    }
    const fileLock = root ? await diagnoseWindowsLocks(resolveUnderRoot(root, payload.source.relativePath)) : undefined
    if (result.errorCode === 'access_denied' && !fileLock) return result
    if (attempt === delays.length) return { ...result, errorCode: 'file_locked', ...(fileLock ? { fileLock } : {}) }
    await wait(delays[attempt], undefined, { signal: ownership?.signal })
  }
}
