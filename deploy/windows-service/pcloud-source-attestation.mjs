import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { withConsistentPcloudDatabase } from './pcloud-maintenance-window-gate.mjs'
import {
  fileSha256,
  CONFLICT_NAME_PATTERN,
  getCurrentFileRow,
  getTaskReferenceCount,
  resolveFolderIdByRelativeDirParts,
} from './pcloud-post-sync-diff-forensics.mjs'

// Source SHA-256 attestation store (HB-2026-167, Karar 1).
//
// WHY this module exists: pCloud's local SQLite DB (already granted
// read-only access to svc-hb-fileagent, HB-2026-163/164/165) stores a
// `file.hash` column, but it is a plain SQLite INTEGER -- confirmed by a
// real query against the real local DB on this machine: sampled values
// span the full 64-bit SIGNED range (e.g. -5965063559331438791), which is
// mathematically impossible for a 256-bit SHA-256 digest to fit in (a
// SQLite INTEGER column caps at 8 bytes / 64 bits; SHA-256 needs 32
// bytes / 256 bits). So `file.hash` CANNOT be, and is not claimed here to
// be, a cryptographically trustworthy content hash -- it is pCloud's own
// internal (fast, non-cryptographic) change-detection value. The
// `filerevision(fileid, hash, ctime, size)` table already treats the
// (fileid, hash) PAIR as the natural revision-identity key (confirmed by
// its own PRIMARY KEY), which this module reuses as the attestation key
// -- but the actual trust anchor is always a SEPARATELY, independently
// computed SHA-256 of the real source bytes, recorded here.
//
// This module runs in an ADMIN/interactive context that has REAL access
// to the pCloud source (P:\ or wherever `sourceCaseRoot` points) -- NOT
// Session 0 / a Windows service (that constraint is exactly why this
// attestation step exists as a separate, offline step in the first
// place; see pcloud-session0-freshness-gate.mjs for the Session-0-safe
// consumer side). It only ever READS source file bytes and READS the
// pCloud DB (via the existing withConsistentPcloudDatabase snapshot
// discipline) -- it never writes to pCloud, source, or target, only to
// its own attestation store.

export const ATTESTATION_RECORD_SCHEMA_VERSION = 'hasarbotu-pcloud-source-attestation-record/1.0.0'
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/

class SafeError extends Error {
  constructor(safeCode) {
    super(safeCode)
    this.name = 'SafeError'
    this.safeCode = safeCode
  }
}

function fail(safeCode) {
  throw new SafeError(safeCode)
}

function assert(condition, safeCode) {
  if (!condition) fail(safeCode)
}

function foldWindows(value) {
  return value.normalize('NFC').toLowerCase()
}

/** Purely DB-based: no filesystem access to the source tree is needed. */
export function resolveTopLevelFolderId(database, topLevelFolderName) {
  const row = database.prepare(
    'SELECT CAST(id AS TEXT) AS id_text FROM folder WHERE parentfolderid = 0 AND name = ?',
  ).get(topLevelFolderName)
  assert(row, 'PCLOUD_TOP_LEVEL_FOLDER_NOT_FOUND')
  return row.id_text
}

export function validValueLossProviderPath(value) {
  return typeof value === 'string' && value.split('/').every(part => part && part !== '.' && part !== '..'
    && !/[\\<>:"|?*\x00-\x1f]/u.test(part) && !/[. ]$/u.test(part))
}

export function resolveValueLossFolder(database, root, parts) {
  const find = database.prepare('SELECT CAST(id AS TEXT) AS id FROM folder WHERE parentfolderid = ? AND name = ?')
  let current = root
  for (const part of parts) {
    const rows = find.all(BigInt(current), part)
    assert(rows.length <= 1, 'PCLOUD_FOLDER_IDENTITY_MISMATCH')
    if (rows.length === 0) return null
    current = rows[0].id
  }
  return current
}

export function resolveValueLossSourceScope(database, topLevelFolderName, scope) {
  const account = database.prepare("SELECT CAST(value AS TEXT) AS id FROM setting WHERE id = 'userid'").get()
  assert(account?.id === scope.accountId, 'PCLOUD_ACCOUNT_IDENTITY_MISMATCH')
  const top = resolveValueLossFolder(database, 0, [topLevelFolderName])
  assert(top !== null, 'PCLOUD_FOLDER_IDENTITY_MISMATCH')
  const folder = resolveValueLossFolder(database, top, scope.path.split('/'))
  assert(folder !== null && folder === scope.folderId, 'PCLOUD_FOLDER_IDENTITY_MISMATCH')
  return { top, folder }
}

/**
 * Filename-safe, unambiguous, deterministic encoding of a (fileId,
 * pCloudHash) revision-identity pair -- the SAME pair for the SAME
 * revision always resolves to the SAME attestation filename, with no
 * separate index needed. pCloudHash can be negative (signed 64-bit); '-'
 * is replaced with a 'neg' prefix rather than relied on as a filename
 * character.
 */
export function attestationFileNameFor(fileId, pCloudHash) {
  const hashBigInt = BigInt(pCloudHash)
  const hashToken = hashBigInt < 0n ? `neg${(-hashBigInt).toString(16)}` : `pos${hashBigInt.toString(16)}`
  return `attestation-${fileId}-${hashToken}.json`
}

/**
 * Shared by both this module (source-side attestation) and
 * pcloud-session0-freshness-gate.mjs (target-side gate evaluation) -- one
 * plain recursive file walk, no pCloud/DB dependency either way.
 */
export function isTemporarySourceEntry(name) {
  // Mirror the domain policy at this portable, dependency-free tool boundary.
  return /^(?:~\$|\.|~)|(?:\.tmp|\.temp|\.part|\.partial|\.crdownload|\.download|\.swp|\.lock|~)$/i.test(name)
    || /^(?:desktop\.ini|thumbs\.db)$/i.test(name)
}

export async function enumerateFilesRecursive(root, relativePrefix = '') {
  const entries = await readdir(path.join(root, relativePrefix), { withFileTypes: true })
  const results = []
  for (const entry of entries) {
    if (isTemporarySourceEntry(entry.name)) continue
    const entryRelative = relativePrefix ? path.win32.join(relativePrefix, entry.name) : entry.name
    if (entry.isDirectory()) {
      results.push(...await enumerateFilesRecursive(root, entryRelative))
    } else if (entry.isFile()) {
      const fullPath = path.join(root, entryRelative)
      const stats = await stat(fullPath)
      results.push({ relativePath: entryRelative, fullPath, sizeBytes: stats.size, changedAt: Math.max(stats.ctimeMs, stats.mtimeMs) })
    }
  }
  return results
}

/**
 * Recursive, DB-only enumeration of every FILE pCloud's local database
 * currently lists under a folder (accumulating relative paths via the
 * recursive CTE itself, mirroring getRemoteInventory's tree-walk style in
 * pcloud-maintenance-window-gate.mjs but scoped to one case folder and
 * returning file rows directly). Needed so a file pCloud's DB still lists
 * but that is MISSING from the target tree is never silently skipped --
 * without this, iterating target files alone would simply never produce
 * an entry for it at all (found as a real gap while building this
 * module, fixed before any test was written against it).
 */
export function enumerateDbFilesUnderFolder(database, folderId) {
  const statement = database.prepare(`
    WITH RECURSIVE tree(id, relpath) AS (
      SELECT ?, ''
      UNION ALL
      SELECT folder.id, CASE WHEN tree.relpath = '' THEN folder.name ELSE tree.relpath || '\\' || folder.name END
      FROM folder
      JOIN tree ON folder.parentfolderid = tree.id
    )
    SELECT
      tree.relpath AS folder_relpath,
      CAST(file.id AS TEXT) AS id_text,
      file.name AS file_name,
      CAST(file.hash AS TEXT) AS hash_text,
      file.size AS size
    FROM file
    JOIN tree ON file.parentfolderid = tree.id
  `)
  return statement.all(BigInt(folderId)).map((row) => ({
    relativePath: row.folder_relpath === '' ? row.file_name : `${row.folder_relpath}\\${row.file_name}`,
    fileId: row.id_text,
    pCloudHash: row.hash_text,
    dbSizeBytes: row.size,
  })).filter((entry) => !entry.relativePath.split(/[\\/]+/).some(isTemporarySourceEntry))
}

function resolveFileDbInfo(database, caseFolderId, relativePath) {
  const fileRelativeParts = relativePath.split(/[\\/]+/).filter((part) => part.length > 0)
  const fileName = fileRelativeParts[fileRelativeParts.length - 1]
  const fileDirParts = fileRelativeParts.slice(0, -1)
  const fileFolderId = fileDirParts.length === 0
    ? caseFolderId
    : resolveFolderIdByRelativeDirParts(database, caseFolderId, fileDirParts)
  if (fileFolderId === null) {
    const error = new SafeError('PCLOUD_FILE_FOLDER_NOT_FOUND')
    error.sourceRelativePath = relativePath
    throw error
  }
  const row = getCurrentFileRow(database, fileFolderId, fileName)
  if (!row) {
    const error = new SafeError('PCLOUD_FILE_ROW_NOT_FOUND')
    error.sourceRelativePath = relativePath
    throw error
  }
  return { fileId: row.id_text, pCloudHash: row.hash_text, dbSizeBytes: row.size }
}

/**
 * Builds (but does not persist) attestation records for every file under
 * a source case folder. Real source bytes ARE read here (SHA-256), which
 * is exactly why this cannot run Session-0-safe -- it needs the same
 * source access `run-pcloud-case-reconciliation.ps1` already requires.
 *
 * PRE identity fence: all of this case's DB rows are first resolved from
 * a SINGLE consistent DB snapshot (one withConsistentPcloudDatabase call
 * for the whole case, not one per file) -- both for efficiency (each
 * snapshot uses a pinned read transaction and SQLite online backup) and correctness (every file's
 * starting fileId/hash comes from the exact same point-in-time view).
 *
 * POST identity fence (mandatory, HB-2026-169 Oncelik 5): SHA-256
 * computation can take real time on a large file, during which pCloud
 * could revise or replace it. Right after hashing EACH file, its
 * fileId/pCloudHash/size are re-resolved from a FRESH DB snapshot and
 * its on-disk size is re-stat'd -- any drift means the SHA-256 no longer
 * corresponds with certainty to the (fileId, pCloudHash) identity it
 * would be filed under, so the record is rejected rather than attested
 * under a possibly-stale pairing.
 */
export async function buildAttestationRecords({
  sourceCaseRoot,
  databasePath,
  topLevelFolderName,
  caseRelativePath,
  attestedBy,
  valueLossSource,
}) {
  assert(typeof sourceCaseRoot === 'string' && sourceCaseRoot.length > 0, 'SOURCE_CASE_ROOT_REQUIRED')
  assert(typeof databasePath === 'string' && databasePath.length > 0, 'DATABASE_PATH_REQUIRED')
  assert(typeof topLevelFolderName === 'string' && topLevelFolderName.length > 0, 'TOP_LEVEL_FOLDER_NAME_REQUIRED')
  assert(typeof caseRelativePath === 'string' && caseRelativePath.length > 0, 'CASE_RELATIVE_PATH_REQUIRED')
  assert(typeof attestedBy === 'string' && attestedBy.length > 0, 'ATTESTED_BY_REQUIRED')

  const caseDirStat = await stat(sourceCaseRoot).catch(() => null)
  assert(caseDirStat && caseDirStat.isDirectory(), 'SOURCE_CASE_ROOT_NOT_FOUND')

  const caseRelativeParts = caseRelativePath.split(/[\\/]+/).filter((part) => part.length > 0)
  let files
  if (valueLossSource) {
    const { path: scope, folderId, accountId, fileName, peerRoot } = valueLossSource
    assert(validValueLossProviderPath(scope) && validValueLossProviderPath(caseRelativePath)
      && (caseRelativePath === scope || caseRelativePath.startsWith(scope + '/'))
      && /^[1-9][0-9]*$/u.test(folderId) && /^[1-9][0-9]*$/u.test(accountId), 'PCLOUD_VALUE_LOSS_SCOPE_INVALID')
    assert(validValueLossProviderPath(fileName) && !fileName.includes('/') && !isTemporarySourceEntry(fileName)
      && !CONFLICT_NAME_PATTERN.test(fileName), 'PCLOUD_VALUE_LOSS_FILE_INVALID')
    assert(path.isAbsolute(sourceCaseRoot) && typeof peerRoot === 'string' && path.isAbsolute(peerRoot), 'SOURCE_AND_PEER_ROOTS_REQUIRED')
    const sourceSuffix = path.sep + path.join(topLevelFolderName, ...caseRelativeParts)
    assert(validValueLossProviderPath(topLevelFolderName) && !topLevelFolderName.includes('/')
      && foldWindows(path.resolve(sourceCaseRoot)).endsWith(foldWindows(sourceSuffix)), 'PCLOUD_VALUE_LOSS_SOURCE_PATH_MISMATCH')
    const fullPath = path.join(sourceCaseRoot, fileName)
    const peerPath = path.join(peerRoot, fileName)
    const [sourceFile, peerFile, sourceRealPath, peerRealPath] = await Promise.all([
      lstat(fullPath), lstat(peerPath), realpath(fullPath), realpath(peerPath),
    ])
    assert(sourceFile.isFile() && peerFile.isFile() && sourceFile.nlink === 1 && peerFile.nlink === 1, 'PCLOUD_VALUE_LOSS_FILE_INVALID')
    assert(foldWindows(sourceRealPath) !== foldWindows(peerRealPath)
      && !(sourceFile.ino && sourceFile.ino === peerFile.ino && sourceFile.dev === peerFile.dev), 'SOURCE_AND_PEER_MUST_DIFFER')
    files = [{ relativePath: fileName, fullPath, sizeBytes: sourceFile.size, sourceFile, peerPath, peerFile }]
  } else files = await enumerateFilesRecursive(sourceCaseRoot)
  const nowIso = new Date().toISOString()

  function resolveCaseFolder(database) {
    const topId = valueLossSource ? resolveValueLossSourceScope(database, topLevelFolderName, valueLossSource).top
      : resolveTopLevelFolderId(database, topLevelFolderName)
    const resolveFolder = valueLossSource ? resolveValueLossFolder : resolveFolderIdByRelativeDirParts
    const caseFolderId = resolveFolder(database, topId, caseRelativeParts)
    assert(caseFolderId !== null, 'PCLOUD_CASE_FOLDER_NOT_FOUND')
    return caseFolderId
  }

  function resolveSource(database, caseFolderId, relativePath) {
    if (valueLossSource) {
      const rows = database.prepare('SELECT id FROM file WHERE parentfolderid = ? AND name = ?').all(BigInt(caseFolderId), relativePath)
      assert(rows.length === 1, 'PCLOUD_FOLDER_IDENTITY_MISMATCH')
    }
    const resolved = resolveFileDbInfo(database, caseFolderId, relativePath)
    if (valueLossSource) assert(getTaskReferenceCount(database, resolved.fileId) === 0, 'PCLOUD_VALUE_LOSS_FILE_SYNC_PENDING')
    return resolved
  }

  // PRE fence: one batched, consistent snapshot for the whole case.
  const dbInfoByRelativePath = await withConsistentPcloudDatabase(databasePath, (database) => {
    const caseFolderId = resolveCaseFolder(database)
    const resolved = new Map()
    for (const file of files) {
      resolved.set(file.relativePath, resolveSource(database, caseFolderId, file.relativePath))
    }
    return resolved
  })

  const records = []
  for (const file of files) {
    const dbInfo = dbInfoByRelativePath.get(file.relativePath)

    // Real, source-of-truth cross-check (PRE): the DB's recorded size for
    // the CURRENT revision must match the size just observed on disk --
    // a mismatch means the file changed between the stat() and the DB
    // snapshot (a real race), and attesting under those conditions would
    // silently bind the WRONG (fileId, hash) key to this SHA-256. Fail
    // closed rather than attest a possibly-stale pairing.
    assert(
      Number(dbInfo.dbSizeBytes) === file.sizeBytes,
      'SOURCE_SIZE_RACE_VS_PCLOUD_DB_DURING_ATTESTATION',
    )

    // Keep hashing sequential so each file's POST fence immediately follows its hash.
    const peerSha256 = file.peerPath ? await fileSha256(file.peerPath) : undefined
    const sha256 = await fileSha256(file.fullPath)
    if (peerSha256 !== undefined) assert(sha256 === peerSha256, 'PCLOUD_VALUE_LOSS_PEER_CONTENT_MISMATCH')

    // Test-only, opt-in-only deterministic pause between hash completion
    // and the POST re-check -- gives a test a reliable window to inject a
    // real DB mutation exactly here, rather than relying on real-world
    // hash timing (flaky). No-op unless a test explicitly sets this env
    // var; never triggered in production (same established pattern as
    // repair-post-sync-stale-target-files.ps1's own identity-fence sync
    // marker).
    if (process.env.HASARBOTU_TEST_IDENTITY_FENCE_SYNC_MARKER === '1') {
      await new Promise((resolve) => { setTimeout(resolve, 100) })
    }

    // POST identity fence (mandatory): re-resolve fileId/pCloudHash/size
    // from a FRESH DB snapshot taken AFTER hashing completed, and re-stat
    // the source file itself, closing the race window a slow hash of a
    // large file would otherwise leave open.
    const postDbInfo = await withConsistentPcloudDatabase(databasePath, database => resolveSource(database, resolveCaseFolder(database), file.relativePath))
    assert(postDbInfo.fileId === dbInfo.fileId, 'IDENTITY_FENCE_FILE_ID_CHANGED_DURING_HASH')
    assert(postDbInfo.pCloudHash === dbInfo.pCloudHash, 'IDENTITY_FENCE_REVISION_CHANGED_DURING_HASH')
    assert(Number(postDbInfo.dbSizeBytes) === file.sizeBytes, 'IDENTITY_FENCE_DB_SIZE_CHANGED_DURING_HASH')
    const postStat = await stat(file.fullPath).catch(() => null)
    assert(postStat !== null, 'IDENTITY_FENCE_SOURCE_FILE_MISSING_AFTER_HASH')
    assert(postStat.size === file.sizeBytes, 'IDENTITY_FENCE_SOURCE_SIZE_CHANGED_DURING_HASH')
    if (file.sourceFile) {
      const sameVersion = (initial, current) => current.isFile() && current.nlink === 1 && current.dev === initial.dev
        && current.ino === initial.ino && current.size === initial.size && current.mtimeMs === initial.mtimeMs && current.ctimeMs === initial.ctimeMs
      assert(sameVersion(file.sourceFile, await lstat(file.fullPath)), 'IDENTITY_FENCE_SOURCE_CHANGED_DURING_HASH')
      assert(sameVersion(file.peerFile, await lstat(file.peerPath)), 'IDENTITY_FENCE_PEER_CHANGED_DURING_HASH')
    }

    records.push({
      SchemaVersion: ATTESTATION_RECORD_SCHEMA_VERSION,
      FileId: dbInfo.fileId,
      PCloudHash: dbInfo.pCloudHash,
      RelativePath: path.win32.join(caseRelativePath, file.relativePath),
      SizeBytes: file.sizeBytes,
      Sha256: sha256,
      AttestedAtUtc: nowIso,
      AttestedBy: attestedBy,
    })
  }

  return records
}

/**
 * Large office databases make a full SQLite snapshot per file prohibitive.
 * Fence the complete batch before hashing and again after every hash has
 * finished. Nothing is returned for persistence until every revision and
 * source size passes the final fence; a change in an earlier file rejects
 * the entire batch. The single-case operator entry point stays unchanged.
 */
export async function buildAttestationRecordsBatch({ cases, databasePath, topLevelFolderName, attestedBy }) {
  assert(Array.isArray(cases) && cases.length > 0 && cases.length <= 20, 'ATTESTATION_BATCH_CASES_INVALID')
  assert(typeof databasePath === 'string' && databasePath.length > 0, 'DATABASE_PATH_REQUIRED')
  assert(typeof topLevelFolderName === 'string' && topLevelFolderName.length > 0, 'TOP_LEVEL_FOLDER_NAME_REQUIRED')
  assert(typeof attestedBy === 'string' && attestedBy.length > 0, 'ATTESTED_BY_REQUIRED')
  const paths = new Set()
  const groups = []
  for (const item of cases) {
    assert(typeof item.sourceCaseRoot === 'string' && item.sourceCaseRoot.length > 0, 'SOURCE_CASE_ROOT_REQUIRED')
    assert(typeof item.caseRelativePath === 'string' && item.caseRelativePath.length > 0, 'CASE_RELATIVE_PATH_REQUIRED')
    assert(!paths.has(item.caseRelativePath), 'ATTESTATION_BATCH_DUPLICATE_CASE')
    paths.add(item.caseRelativePath)
    groups.push({ ...item, files: await enumerateFilesRecursive(item.sourceCaseRoot) })
  }
  function resolveGroups(database) {
    const topId = resolveTopLevelFolderId(database, topLevelFolderName)
    return groups.map((group) => {
      const folderId = resolveFolderIdByRelativeDirParts(database, topId, group.caseRelativePath.split(/[\\/]+/).filter(Boolean))
      assert(folderId !== null, 'PCLOUD_CASE_FOLDER_NOT_FOUND')
      return group.files.map((file) => resolveFileDbInfo(database, folderId, file.relativePath))
    })
  }
  const before = await withConsistentPcloudDatabase(databasePath, resolveGroups)
  const records = []
  for (const [groupIndex, group] of groups.entries()) {
    for (const [fileIndex, file] of group.files.entries()) {
      const info = before[groupIndex][fileIndex]
      assert(Number(info.dbSizeBytes) === file.sizeBytes, 'SOURCE_SIZE_RACE_VS_PCLOUD_DB_DURING_ATTESTATION')
      let sha256
      try {
        sha256 = await fileSha256(file.fullPath)
      } catch (error) {
        if (!['ENOENT', 'EACCES', 'EPERM', 'EIO'].includes(error?.code)) throw error
        const failure = new SafeError('SOURCE_FILE_READ_FAILED')
        failure.cause = error
        failure.sourceRelativePath = path.win32.join(group.caseRelativePath, file.relativePath)
        failure.fileSystemCode = error.code
        throw failure
      }
      if (process.env.HASARBOTU_TEST_IDENTITY_FENCE_SYNC_MARKER === '1') {
        await new Promise((resolve) => { setTimeout(resolve, 100) })
      }
      records.push({
        SchemaVersion: ATTESTATION_RECORD_SCHEMA_VERSION,
        FileId: info.fileId,
        PCloudHash: info.pCloudHash,
        RelativePath: path.win32.join(group.caseRelativePath, file.relativePath),
        SizeBytes: file.sizeBytes,
        Sha256: sha256,
        AttestedAtUtc: new Date().toISOString(),
        AttestedBy: attestedBy,
      })
    }
  }
  const after = await withConsistentPcloudDatabase(databasePath, resolveGroups)
  for (const [groupIndex, group] of groups.entries()) {
    for (const [fileIndex, file] of group.files.entries()) {
      const original = before[groupIndex][fileIndex]
      const current = after[groupIndex][fileIndex]
      assert(current.fileId === original.fileId, 'IDENTITY_FENCE_FILE_ID_CHANGED_DURING_HASH')
      assert(current.pCloudHash === original.pCloudHash, 'IDENTITY_FENCE_REVISION_CHANGED_DURING_HASH')
      assert(Number(current.dbSizeBytes) === file.sizeBytes, 'IDENTITY_FENCE_DB_SIZE_CHANGED_DURING_HASH')
      const source = await stat(file.fullPath).catch(() => null)
      assert(source !== null, 'IDENTITY_FENCE_SOURCE_FILE_MISSING_AFTER_HASH')
      assert(source.size === file.sizeBytes, 'IDENTITY_FENCE_SOURCE_SIZE_CHANGED_DURING_HASH')
    }
  }
  return records
}

// A difference in the mirror is a warning, never a source for attestations.
// Use the agent's matching observation only until the local file changes.
async function mirrorDiffers(file, record, observation) {
  if (file.sizeBytes !== record.SizeBytes) return true
  if (observation?.[0] === record.Sha256 && observation[1] >= file.changedAt) return false
  return await fileSha256(file.fullPath) !== record.Sha256
}

/** Select changed revisions without re-hashing unchanged source bytes. */
export async function findCasesNeedingAttestation({ cases, databasePath, topLevelFolderName, attestationStoreDirectory, directSourceRoot }) {
  const groups = []
  const heldCases = []
  const canonicalRoot = (root) => process.platform === 'win32' ? path.resolve(root).toUpperCase() : path.resolve(root)
  if (directSourceRoot !== undefined) {
    assert(typeof directSourceRoot === 'string' && path.isAbsolute(directSourceRoot), 'DIRECT_SOURCE_ROOT_INVALID')
  }
  for (const item of cases) {
    if (directSourceRoot === undefined) {
      assert(canonicalRoot(item.sourceCaseRoot) !== canonicalRoot(item.targetCaseRoot), 'INDEPENDENT_SOURCE_ROOT_REQUIRED')
    } else {
      // Direct-drive installations hash the administrator-configured pCloud source
      // itself. A local mirror can never opt in under a different case path.
      const configuredRoot = canonicalRoot(directSourceRoot)
      const configuredCase = canonicalRoot(path.resolve(directSourceRoot, item.caseRelativePath))
      assert(!path.isAbsolute(item.caseRelativePath) && configuredCase.startsWith(configuredRoot + path.sep)
        && canonicalRoot(item.sourceCaseRoot) === configuredCase
        && canonicalRoot(item.targetCaseRoot) === configuredCase, 'DIRECT_SOURCE_CASE_ROOT_MISMATCH')
    }
    try {
      groups.push({ ...item, original: item, files: await enumerateFilesRecursive(item.targetCaseRoot) })
    } catch (error) {
      if (!['ENOENT', 'EACCES', 'EPERM'].includes(error?.code)) throw error
      heldCases.push({ caseRelativePath: item.caseRelativePath, code: error.code })
    }
  }
  const resolved = await withConsistentPcloudDatabase(databasePath, (database) => {
    const topId = resolveTopLevelFolderId(database, topLevelFolderName)
    return groups.map((group) => {
      try {
        const folderId = resolveFolderIdByRelativeDirParts(database, topId, group.caseRelativePath.split(/[\\/]+/).filter(Boolean))
        assert(folderId !== null, 'PCLOUD_CASE_FOLDER_NOT_FOUND')
        if (group.mirrorTracking && !directSourceRoot) return enumerateDbFilesUnderFolder(database, folderId)
        return group.files.map((file) => resolveFileDbInfo(database, folderId, file.relativePath))
      } catch (error) {
        if (!error?.safeCode) throw error
        heldCases.push({ caseRelativePath: group.caseRelativePath, code: error.safeCode,
          sourceRelativePath: error.sourceRelativePath ? path.win32.join(group.caseRelativePath, error.sourceRelativePath) : undefined })
        return null
      }
    })
  })
  const casesToRefresh = []
  let checkedFiles = 0
  for (const [index, group] of groups.entries()) {
    if (resolved[index] === null) continue
    const mirror = group.mirrorTracking && !directSourceRoot
      ? new Map(group.files.map(file => [file.relativePath, file])) : null
    let warning, refresh = false
    const warn = (code, relativePath) => {
      warning ??= { caseRelativePath: group.caseRelativePath, code, counts: {},
        sourceRelativePath: path.win32.join(group.caseRelativePath, relativePath) }
      warning.counts[code] = (warning.counts[code] ?? 0) + 1
    }
    for (const [fileIndex, info] of resolved[index].entries()) {
      let file = mirror ? mirror.get(info.relativePath) : group.files[fileIndex]
      if (mirror) {
        if (!file) {
          const key = info.relativePath.normalize('NFC').toUpperCase()
          const aliases = [...mirror.values()].filter(f => f.relativePath.normalize('NFC').toUpperCase() === key)
          if (aliases.length === 1) file = aliases[0]
          warn(file ? 'filename_case' : 'missing_target', info.relativePath)
        }
        if (file) mirror.delete(file.relativePath)
        if (refresh) continue
      }
      let record
      try {
        record = await readAttestationRecord(attestationStoreDirectory, info.fileId, info.pCloudHash)
      } catch (error) {
        if (!error?.safeCode && !(error instanceof SyntaxError)) throw error
        // A damaged proof must be regenerated from the independent source.
        record = null
      }
      checkedFiles += 1
      const expectedRelativePath = path.win32.join(group.caseRelativePath, info.relativePath ?? file.relativePath)
      // Windows filename casing can differ between P: and the local mirror.
      // FileId/revision, record integrity and size must still match exactly.
      const sameRelativePath = record?.RelativePath === expectedRelativePath
        || (process.platform === 'win32' && typeof record?.RelativePath === 'string'
          && record.RelativePath.toUpperCase() === expectedRelativePath.toUpperCase())
      if (!record || !SHA256_HEX_PATTERN.test(record.Sha256)
        || record.SizeBytes !== Number(info.dbSizeBytes)
        || !sameRelativePath) {
        refresh = true
        // The office runner checks this case again after refreshing its proofs.
        if (mirror) continue
        break
      }
      if (mirror && file) {
        try {
          const observed = group.mirrorTracking[expectedRelativePath.replaceAll('\\', '/')]
          if (await mirrorDiffers(file, record, observed)) {
            warn(file.sizeBytes === 0 ? 'empty_target' : 'case_content_conflict', file.relativePath)
          }
        } catch (error) {
          if (!['ENOENT', 'EACCES', 'EPERM', 'EIO', 'EBUSY'].includes(error.code)) throw error
          warn(error.code, file.relativePath)
        }
      }
    }
    if (refresh) casesToRefresh.push(group.original)
    if (mirror) for (const path of mirror.keys()) warn('PCLOUD_FILE_ROW_NOT_FOUND', path)
    if (warning) heldCases.push(warning)
  }
  return { casesToRefresh, heldCases, checkedFiles }
}

/**
 * Persists one attestation record as its own file, named deterministically
 * from (FileId, PCloudHash) -- callers are responsible for the store
 * directory's ACL (Administrators-only WRITE; a read grant for
 * svc-hb-fileagent is a SEPARATE, not-yet-applied decision, see
 * DECISION_LOG HB-2026-167 SS "Açık kalan"). This function itself performs
 * no ACL work -- it only writes plain files, matching every other
 * evidence-writing helper in this directory (the .ps1 wrapper is
 * responsible for admin-only ACL + hash sidecar, same as
 * Write-AdminOnlyEvidence elsewhere).
 */
export async function writeAttestationRecord(storeDirectory, record) {
  assert(record && typeof record.FileId === 'string' && typeof record.PCloudHash === 'string', 'INVALID_ATTESTATION_RECORD')
  assert(SHA256_HEX_PATTERN.test(record.Sha256), 'INVALID_ATTESTATION_SHA256')
  await mkdir(storeDirectory, { recursive: true })
  const fileName = attestationFileNameFor(record.FileId, record.PCloudHash)
  const fullPath = path.join(storeDirectory, fileName)
  const json = JSON.stringify(record, null, 2)
  await writeFile(fullPath, json, 'utf8')
  const sha256 = createHash('sha256').update(json, 'utf8').digest('hex')
  await writeFile(`${fullPath}.sha256`, `${sha256}  ${fileName}\n`, 'utf8')
  return { fileName, sha256 }
}

/**
 * Reads back and hash-verifies one attestation record for a given
 * (fileId, pCloudHash) revision-identity pair. Returns null (not an
 * error) when no attestation exists for that exact revision -- this is
 * the NORMAL, expected "unknown" case, not a failure.
 */
export async function readAttestationRecord(storeDirectory, fileId, pCloudHash) {
  const fileName = attestationFileNameFor(fileId, pCloudHash)
  const fullPath = path.join(storeDirectory, fileName)
  const json = await readFile(fullPath, 'utf8').catch((error) => {
    if (error?.code === 'ENOENT') return null
    throw error
  })
  if (json === null) return null
  const sidecar = await readFile(`${fullPath}.sha256`, 'utf8').catch(() => null)
  assert(sidecar !== null, 'ATTESTATION_SHA256_SIDECAR_MISSING')
  const expectedHash = sidecar.trim().split(/\s+/)[0]
  const actualHash = createHash('sha256').update(json, 'utf8').digest('hex')
  assert(expectedHash === actualHash, 'ATTESTATION_RECORD_HASH_MISMATCH')
  const record = JSON.parse(json)
  assert(record.SchemaVersion === ATTESTATION_RECORD_SCHEMA_VERSION, 'ATTESTATION_RECORD_SCHEMA_INVALID')
  assert(record.FileId === fileId && record.PCloudHash === pCloudHash, 'ATTESTATION_RECORD_KEY_MISMATCH')
  return record
}
