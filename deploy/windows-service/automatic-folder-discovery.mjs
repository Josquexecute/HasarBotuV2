import { createHash } from 'node:crypto'
import { constants, createReadStream, watch } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, readFile, writeFile, rename, lstat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export async function startAutomaticFolderDiscovery(configFile, { once = false, signal, onStatus } = {}) {
  if (!isAbsolute(configFile)) throw new Error('automatic_folder_absolute_config_required')
  const config = JSON.parse(await readFile(configFile, 'utf8'))
  const fields = ['intervalMs', 'pcloudDatabasePath', 'policy', 'runtimeDirectory', 'sourceRoot', 'statusFile', 'topLevelFolderName']
  if (Object.keys(config).filter(key => !['trackRegisteredMoves','yearFolder','officeInventoryOnly','attestationStoreDirectory','localIdentityFile'].includes(key)).sort().join(',') !== fields.sort().join(',')
    || (config.localIdentityFile !== undefined && (typeof config.localIdentityFile !== 'string' || !isAbsolute(config.localIdentityFile)))
    || (config.trackRegisteredMoves !== undefined && typeof config.trackRegisteredMoves !== 'boolean')
    || (config.officeInventoryOnly !== undefined && typeof config.officeInventoryOnly !== 'boolean')
    || (config.officeInventoryOnly && (config.yearFolder !== undefined || !config.trackRegisteredMoves))
    || (config.attestationStoreDirectory !== undefined && (typeof config.attestationStoreDirectory !== 'string' || !isAbsolute(config.attestationStoreDirectory)))
    || (config.yearFolder !== undefined && (typeof config.yearFolder !== 'string' || !/^\d{4}(?: (?:OFİS|UZAKTAN))?$/u.test(config.yearFolder.toLocaleUpperCase('tr'))))
    || ![config.runtimeDirectory, config.sourceRoot, config.pcloudDatabasePath, config.statusFile].every(value => typeof value === 'string' && isAbsolute(value))
    || typeof config.topLevelFolderName !== 'string' || !config.topLevelFolderName
    || !Number.isInteger(config.intervalMs) || config.intervalMs < 15_000 || config.intervalMs > 900_000
    || resolve(dirname(configFile)) !== resolve(dirname(config.statusFile))) throw new Error('automatic_folder_invalid_config')
  const localProfile = config.localIdentityFile && JSON.parse(await readFile(config.localIdentityFile, 'utf8'))
  if (config.localIdentityFile && !localProfile?.ids) throw new Error('source_unavailable')
  const runtime = config.runtimeDirectory
  const load = file => import(pathToFileURL(join(runtime, file)))
  const { automaticFolderPolicySchema, registerAutomaticFolders } = await load('services/api/dist/cases/automatic-folder-registration.js')
  const { discoverPlateFolders } = await load('services/api/dist/cases/folder-discovery.js')
  const { inspectCaseListIntegrity } = await load('services/api/dist/cases/visibility-integrity.js')
  const reconcileOfficeFolderInventory = config.officeInventoryOnly
    ? (await load('services/api/dist/cases/office-folder-inventory.js')).reconcileOfficeFolderInventory : undefined
  const { planSourceFolderRelocation, applySourceFolderRelocation, readTrackedFolderIdentity, readWorkspaceFolderIdentity } = await load('services/api/dist/cases/source-folder-relocation.js')
  const { completeFolderChecks, hasFolderCheckRequestedDuringScan } = await load('services/api/dist/cases/folder-recovery-store.js')
  const { folderManagementJoin, pendingPlateCorrection, plateCorrectionIssue, renameRequestedPlateFolder } = await load('services/api/dist/cases/folder-management-store.js')
  const { createAuditService } = await load('services/api/dist/audit/service.js')
  const audit = createAuditService()
  const { readV1Sidecar } = await load('services/api/dist/v1-import/store.js')
  const { buildV1SourceIdentityMaterial, casePlateFolderName, parseRelativePath, parseSourcePlateFolderName, plateSearchKey } = await load('services/api/node_modules/@hasarbotu/domain/dist/index.js')
  const { withConsistentPcloudDatabase } = await load('tools/pcloud-maintenance-window-gate.mjs')
  const { resolveTopLevelFolderId, readAttestationRecord } = await load('tools/pcloud-source-attestation.mjs')
  const { resolveFolderIdByRelativeDirParts } = await load('tools/pcloud-post-sync-diff-forensics.mjs')
  const policy = automaticFolderPolicySchema.parse(config.policy)
  const pg = createRequire(join(runtime, 'services/api/package.json'))('pg')
  if (!process.env.DATABASE_URL) throw new Error('automatic_folder_database_configuration_required')
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 10_000, statement_timeout: 30_000 })
  const previous = new Map()
  const previousMoves = new Map()
  let lastLogStatus
  let lastComplete
  try {
    const previous = JSON.parse(await readFile(config.statusFile, 'utf8')).folderAlerts
    if (previous?.organizationId === policy.organizationId && previous.storageRootKey === policy.storageRootKey) lastComplete = previous
  } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error }
  let previousInventoryHash
  let lastIntegrityCheck = 0, visibilityIntegrity
  const SETTLE_MS = 1000
  const OPERATOR_CHECK_POLL_MS = 3000
  const pathKey = path => path.normalize('NFC').toUpperCase().normalize('NFC')
  let watcher, watchErrorCode, changed = false, confirming = false, wake
  const discoveryOptions = { ...(config.officeInventoryOnly ? { officeOnly: true } : {}), yearFolder: config.yearFolder }
  const inventoryHash = (folders, ids) => createHash('sha256').update(JSON.stringify(folders.map(folder =>
    [folder.relativePath, String(ids.get(folder.relativePath))]).sort((a, b) => a[0].localeCompare(b[0])))).digest('hex')
  async function saveStatus(status, alerts, settlingPending = false) {
    const checkedAt = new Date().toISOString()
    const temporary = config.statusFile + '.' + process.pid + '.' + Date.now() + '.tmp'
    const snapshot = alerts && { organizationId: policy.organizationId, storageRootKey: policy.storageRootKey, checkedAt, items: alerts }
    if (snapshot && !settlingPending) lastComplete = snapshot
    await writeFile(temporary, JSON.stringify({ ...status, checkedAt, folderAlerts: lastComplete,
      partialAlerts: settlingPending ? snapshot : undefined }, null, 2), { flag: 'wx' })
    await rename(temporary, config.statusFile)
    // Paths, names and credentials stay in the administrator-owned configuration.
    const log = JSON.stringify({ status: status.status, ...(status.code === undefined ? {} : { code: status.code }), created: status.created ?? 0, deferred: status.deferred ?? 0, relocated: status.relocated ?? 0, relocationDeferred: status.relocationDeferred ?? 0,
      ...(status.plateFoldersRenamed === undefined ? {} : { plateFoldersRenamed: status.plateFoldersRenamed }),
      ...(status.visibilityIntegrity ? { visibilityIntegrity: status.visibilityIntegrity } : {}),
      ...(status.archived === undefined ? {} : { archived: status.archived, restored: status.restored, statusUpdated: status.statusUpdated, inventoryDeferred: status.inventoryDeferred }) })
    if (log !== lastLogStatus || status.created) { onStatus?.(log); lastLogStatus = log }
  }
  async function safeDirectory(relativePath) {
    let absolute = config.sourceRoot
    for (const part of ['', ...relativePath.split('/')]) {
      if (part) absolute = join(absolute, part)
      const info = await lstat(absolute)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('source_unavailable')
    }
    return absolute
  }
  async function resolveIds(folders) {
    if (localProfile) {
      const { localFolderIds } = await import('./local-storage.mjs')
      return localFolderIds(localProfile, config.sourceRoot, folders)
    }
    return withConsistentPcloudDatabase(config.pcloudDatabasePath, cloud => {
      const rootId = resolveTopLevelFolderId(cloud, config.topLevelFolderName)
      return new Map(folders.map(folder => [folder.relativePath, resolveFolderIdByRelativeDirParts(cloud, rootId, folder.relativePath.split('/'))]))
    })
  }
  async function oldPathAbsent(relativePath) {
    try { await safeDirectory(relativePath); return false }
    catch (error) { if (error.code === 'ENOENT') return true; throw error }
  }
  async function backupRecreatedFolder(row, folder, content, sourceFolderId, targetPath) {
    const { sha256 } = await import('./local-storage.mjs')
    const expected = new Map(content.files.map(file => [file.relativePath, file.sha256]))
    if (!expected.size || expected.size !== content.files.length) throw new Error('folder_relocation_content_identity_required')
    const marker = '.hasarbotu-workspace.json'
    const source = await safeDirectory(folder.relativePath)
    expected.set(marker, await sha256(join(source, marker)))
    const directories = []
    const checked = new Set()
    async function visit(path) {
      const base = await safeDirectory(path ? folder.relativePath + '/' + path : folder.relativePath)
      for (const file of await readdir(base, { withFileTypes: true })) {
        const relative = path ? path + '/' + file.name : file.name
        if (file.isSymbolicLink() || !parseRelativePath(relative).ok) throw new Error('source_changed')
        if (file.isDirectory()) {
          directories.push(relative)
          await visit(relative)
        } else {
          if (!file.isFile() || !expected.has(relative) || await sha256(join(source,relative)) !== expected.get(relative)) {
            throw new Error('folder_relocation_content_changed')
          }
          checked.add(relative)
        }
      }
    }
    await visit('')
    if (checked.size !== expected.size) throw new Error('folder_relocation_content_changed')
    const evidence = (await pool.query(`SELECT to_jsonb(c) AS record,to_jsonb(l) AS location,to_jsonb(r) AS registration,m.details AS request
      FROM cases c JOIN case_locations l ON l.organization_id=c.organization_id AND l.case_id=c.id
      JOIN case_folder_registrations r ON r.organization_id=c.organization_id AND r.case_id=c.id
      ${folderManagementJoin} WHERE c.organization_id=$1 AND c.id=$2 AND (
        (m.id=$3 AND ${pendingPlateCorrection}) OR ($3 IS NULL AND l.relative_path=$6 AND l.verification_status='verified'))
      AND NOT EXISTS(SELECT 1 FROM case_folder_registrations x WHERE x.organization_id=c.organization_id AND x.storage_root_key=$4 AND x.source_folder_id=$5)`,
    [policy.organizationId,row.case_id,row.plate_correction_request_id,policy.storageRootKey,sourceFolderId,folder.relativePath])).rows[0]
    if (!evidence || evidence.registration.source_folder_id !== row.source_folder_id || evidence.location.version !== row.location_version) {
      throw new Error('folder_relocation_plate_correction_stale')
    }
    const manifest = JSON.stringify({ ...evidence, sourceFolderId, targetPath, files:[...expected], directories })
    const digest = createHash('sha256').update(manifest).digest('hex')
    // Store outside the watched drive in the scanner's restricted configuration directory.
    const backup = join(dirname(configFile), 'plate-' + digest)
    try {
      const exists = await lstat(backup).catch(e => { if (e.code !== 'ENOENT') throw e })
      if (!exists) {
        const stage = await mkdtemp(backup + '.stage-')
        await mkdir(join(stage,'source'))
        for (const path of directories) await mkdir(join(stage,'source',path))
        for (const [path,hash] of expected) {
          const target = join(stage,'source',path)
          await copyFile(join(source,path), target, constants.COPYFILE_EXCL)
          if (await sha256(target) !== hash) throw new Error('backup_changed')
        }
        await writeFile(join(stage,'manifest.json'), manifest, { flag:'wx', flush:true })
        await rename(stage,backup)
      } else if (!exists.isDirectory() || exists.isSymbolicLink()) throw new Error('backup_changed')
      if (await readFile(join(backup,'manifest.json'),'utf8') !== manifest) throw new Error('backup_changed')
      for (const [path,hash] of expected) if (await sha256(join(backup,'source',path)) !== hash) throw new Error('backup_changed')
    } catch { throw new Error('folder_relocation_backup_failed') }
  }
  async function renamePlateFolder(row, folder, sourceFolderId, recreated) {
    const plate = row.plate_normalized.toUpperCase()
    if (!/^[\p{L}\p{N}]+$/u.test(plate)) throw new Error('folder_relocation_plate_target_missing')
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${[...plate].join('[\\s.\\-]*')}(?![\\p{L}\\p{N}])`, 'giu')
    const occurrences = [...folder.folderName.matchAll(pattern)]
    if (occurrences.length !== 1) throw new Error('folder_relocation_plate_target_missing')
    const [oldPlate] = occurrences, newPlate = /\s/u.test(oldPlate[0]) ? row.corrected_plate : plateSearchKey(row.corrected_plate)
    let name = folder.folderName.slice(0, oldPlate.index) + newPlate + folder.folderName.slice(oldPlate.index + oldPlate[0].length)
    if (plateSearchKey(parseSourcePlateFolderName(name)?.plate ?? '') !== plateSearchKey(row.corrected_plate)) {
      const compact = casePlateFolderName(row.corrected_plate)
      const suffix = folder.parsedName?.suffix
      name = suffix ? `PLAKA - ${plateSearchKey(row.corrected_plate)} - ${suffix}` : compact
    }
    const targetPath = row.relative_path.slice(0, row.relative_path.lastIndexOf('/') + 1) + name
    if (!parseRelativePath(targetPath).ok) throw new Error('folder_relocation_plate_target_missing')
    if (recreated) {
      if (localProfile || !await oldPathAbsent(targetPath)) throw new Error('folder_relocation_rename_conflict')
      const current = await discoverPlateFolders(config.sourceRoot, discoveryOptions)
      let owners = 0
      for (const candidate of current) if (await readWorkspaceMarker(candidate) === recreated.workspaceId) owners++
      if (owners !== 1) throw new Error('folder_workspace_identity_ambiguous')
      await backupRecreatedFolder(row, folder, recreated.content, sourceFolderId, targetPath)
    }
    await renameRequestedPlateFolder(pool, policy.organizationId, policy.storageRootKey, row.plate_correction_request_id,
      row.source_folder_id, row.relative_path, targetPath, async () => {
        const source = await safeDirectory(row.relative_path)
        if (recreated) {
          await withConsistentPcloudDatabase(config.pcloudDatabasePath, cloud => {
            if (cloud.prepare('SELECT 1 FROM folder WHERE id=?').get(BigInt(row.source_folder_id))) throw new Error('source_previous_path_exists')
          })
          if (await readWorkspaceMarker(folder) !== recreated.workspaceId) throw new Error('source_changed')
          for (const other of await discoverPlateFolders(config.sourceRoot, discoveryOptions)) {
            if (pathKey(other.relativePath) !== pathKey(folder.relativePath) && await readWorkspaceMarker(other) === recreated.workspaceId) {
              throw new Error('folder_workspace_identity_ambiguous')
            }
          }
          await verifyTrackedContents(folder, recreated.content, row.relative_path)
        }
        const ids = await resolveIds([folder, { relativePath: targetPath }])
        if (String(ids.get(row.relative_path)) !== sourceFolderId) throw new Error('source_changed')
        const target = join(dirname(source), name)
        const existing = await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error })
        if (existing || ids.get(targetPath) != null) throw new Error('folder_relocation_rename_conflict')
        // Windows rename rejects an existing destination directory even if it appears after the check.
        try { await rename(source, target) }
        catch (error) {
          if (!['EACCES','EPERM','EBUSY','EEXIST','ENOTEMPTY','EINVAL','ENOSYS','ENOENT'].includes(error.code)) throw error
          throw new Error('folder_relocation_rename_failed')
        }
      })
  }
  async function trackedContinuity(folder, identity, previousPath) {
    if (localProfile || !config.attestationStoreDirectory) return undefined
    const candidates = await withConsistentPcloudDatabase(config.pcloudDatabasePath, cloud => {
      const root = resolveTopLevelFolderId(cloud, config.topLevelFolderName)
      return identity.files.flatMap(file => {
        const parts = file.relativePath.split('/'), name = parts.pop()
        const parent = resolveFolderIdByRelativeDirParts(cloud, root, [...folder.relativePath.split('/'), ...parts])
        if (parent === null || parent === undefined) return []
        const row = cloud.prepare('SELECT CAST(id AS TEXT) id,CAST(hash AS TEXT) hash FROM file WHERE parentfolderid=? AND name=?').get(BigInt(parent), name)
        return row ? [{ ...file, fileId: row.id, pcloudHash: row.hash }] : []
      })
    })
    const result = []
    for (const file of candidates) {
      if (result.some(item => item.sha256 === file.sha256)) continue
      let record
      try { record = await readAttestationRecord(config.attestationStoreDirectory, file.fileId, file.pcloudHash) }
      catch (error) {
        if (['ATTESTATION_SHA256_SIDECAR_MISSING', 'ATTESTATION_RECORD_HASH_MISMATCH', 'ATTESTATION_RECORD_SCHEMA_INVALID', 'ATTESTATION_RECORD_KEY_MISMATCH'].includes(error.safeCode)) throw new Error('folder_relocation_content_changed')
        throw error
      }
      if (!record) continue
      if (record.SchemaVersion !== 'hasarbotu-pcloud-source-attestation-record/1.0.0' || record.FileId !== file.fileId
        || record.PCloudHash !== file.pcloudHash || record.Sha256 !== file.sha256
        || record.RelativePath?.replaceAll('\\', '/').normalize('NFC') !== (previousPath + '/' + file.relativePath).normalize('NFC')) continue
      result.push({ ...file, attestationHash: createHash('sha256').update(JSON.stringify(record)).digest('hex') })
      if (result.length === 2) return result
    }
    return undefined
  }
  async function verifyTrackedContents(folder, identity, previousPath) {
    let continuityVerified = 0
    for (const file of identity.files) {
      const retainedIdentity = identity.continuity?.some(item => item.relativePath === file.relativePath)
      try {
        const parent = file.relativePath.split('/').slice(0, -1).join('/')
        await safeDirectory(parent ? folder.relativePath + '/' + parent : folder.relativePath)
        const path = join(config.sourceRoot, folder.relativePath, file.relativePath)
        const info = await lstat(path)
        if (!info.isFile() || info.isSymbolicLink()) throw new Error('source_changed')
        const digest = createHash('sha256')
        for await (const bytes of createReadStream(path)) {
          if (signal?.aborted) throw new Error('source_unavailable')
          digest.update(bytes)
        }
        if (digest.digest('hex') !== file.sha256) throw new Error('folder_relocation_content_changed')
        if (retainedIdentity) continuityVerified++
      } catch (error) {
        // Missing historical documents do not invalidate unchanged, attested pCloud file IDs.
        // Their tracking/review rows and former paths remain intact in the location history.
        if (error.code !== 'ENOENT' || !identity.continuity || retainedIdentity) throw error
      }
    }
    if (identity.continuity && (continuityVerified !== 2
      || JSON.stringify(await trackedContinuity(folder, identity, previousPath)) !== JSON.stringify(identity.continuity))) throw new Error('source_changed')
  }
  async function readWorkspaceMarker(folder) {
    await safeDirectory(folder.relativePath)
    const markerPath = join(config.sourceRoot, folder.relativePath, '.hasarbotu-workspace.json')
    try {
      const metadata = await lstat(markerPath)
      if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 1024) throw new Error('source_changed')
      const marker = JSON.parse(await readFile(markerPath, 'utf8'))
      if (marker.schemaVersion !== 'hasarbotu-workspace/1' || typeof marker.workspaceId !== 'string'
        || !/^[0-9a-f-]{36}$/i.test(marker.workspaceId) || Object.keys(marker).length !== 2) throw new Error('source_changed')
      return marker.workspaceId.toLowerCase()
    } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  async function verifyStandaloneMove(move) {
    if (signal?.aborted || !parseRelativePath(move.standalone_source).ok || !move.identity) return false
    try {
      if (!await oldPathAbsent(move.standalone_source)) return false
      await safeDirectory(move.relative_path)
      if (move.identity.kind === 'pcloud') return move.identity.sourceFolderId === move.source_folder_id
      return await readWorkspaceMarker({ relativePath: move.relative_path }) === move.identity.workspaceId
    } catch { return false }
  }
  async function reconcileMoves(discovered, ids, registered, markers, duplicateMarkers, recoveredRequests) {
    const result = { relocated: 0, relocationDeferred: 0, relocationSettling: 0, relocationIssues: [] }
    if (!config.trackRegisteredMoves) return result
    const seen = new Set()
    const expected = new Set(['source_changed', 'source_unavailable', 'source_previous_path_exists', 'folder_relocation_operation_active',
      'folder_relocation_case_changed', 'folder_relocation_case_not_found', 'folder_relocation_location_changed', 'folder_relocation_plan_stale',
      'folder_relocation_location_in_use', 'folder_relocation_registered_identity_required', 'folder_relocation_plate_mismatch',
      'folder_relocation_plate_correction_stale', 'folder_relocation_plate_in_use',
      'folder_relocation_content_identity_required', 'folder_relocation_content_changed', 'folder_relocation_already_registered',
      'folder_admin_required', 'folder_active_root_required', 'folder_relocation_workspace_identity_required',
      'folder_relocation_backup_failed','folder_relocation_rename_conflict','folder_relocation_rename_failed',
      'folder_workspace_identity_ambiguous','folder_relocation_plate_target_missing'])
    for (const folder of discovered) {
      if (signal?.aborted) break
      const id = ids.get(folder.relativePath)
      if (id === undefined || id === null) continue
      let row = registered.get(String(id)), contentIdentity, workspaceIdentity
      const workspaceId = markers.get(folder.relativePath)
      if (workspaceId && duplicateMarkers.has(workspaceId)) {
        result.relocationDeferred++
        result.relocationIssues.push({ sourceFolderId: String(id), code: 'folder_workspace_identity_ambiguous' })
        continue
      }
      if (!row && workspaceId) {
        row = (await pool.query(`SELECT c.id AS case_id,c.version AS case_version,c.lifecycle_status,
          l.id AS location_id,l.relative_path,l.version AS location_version,r.source_folder_id,
          CASE WHEN ${pendingPlateCorrection} THEN m.id END plate_correction_request_id
          FROM case_workspace_provisionings w JOIN cases c ON c.organization_id=w.organization_id AND c.id=w.case_id
          JOIN case_locations l ON l.organization_id=c.organization_id AND l.case_id=c.id AND l.storage_root_key=w.storage_root_key
          LEFT JOIN case_folder_registrations r ON r.organization_id=c.organization_id AND r.case_id=c.id AND r.storage_root_key=w.storage_root_key
          ${folderManagementJoin}
          WHERE w.organization_id=$1 AND w.id=$2 AND w.storage_root_key=$3 AND w.status='ready'
            AND (r.case_id IS NOT NULL OR (NOT c.is_archived AND w.relative_path=l.relative_path))`,
        [policy.organizationId, workspaceId, policy.storageRootKey])).rows[0]
        if (row) workspaceIdentity = { kind: 'workspace', workspaceId, previousSourceFolderId: row.source_folder_id }
      }
      // Pre-marker manual workspaces have no cloud binding. A unique case plus its
      // complete recorded file contents can prove continuity; its name alone cannot.
      if (!row && !workspaceId && config.officeInventoryOnly) {
        const candidates = (await pool.query(`SELECT c.id AS case_id,c.version AS case_version,c.lifecycle_status,c.is_archived,
          l.id AS location_id,l.relative_path,l.version AS location_version,
          (SELECT a.details->>'managedArchive' FROM audit_events a WHERE a.organization_id=c.organization_id AND a.resource_id=c.id::text
            AND a.action='case.office_inventory_reconciled' ORDER BY a.occurred_at DESC,a.id DESC LIMIT 1) managed_archive,
          (SELECT a.details->>'disposition' FROM audit_events a WHERE a.organization_id=c.organization_id AND a.resource_id=c.id::text
            AND a.action='case.folder_management_changed' ORDER BY a.occurred_at DESC,a.id DESC LIMIT 1) management_disposition,
          EXISTS(SELECT 1 FROM case_folder_registrations r WHERE r.organization_id=c.organization_id AND r.case_id=c.id) registered,
          EXISTS(SELECT 1 FROM case_workspace_provisionings w WHERE w.organization_id=c.organization_id AND w.case_id=c.id
            AND w.storage_root_key=$2 AND w.relative_path=l.relative_path AND w.status='ready') workspace_ready
          FROM cases c LEFT JOIN case_locations l ON l.organization_id=c.organization_id AND l.case_id=c.id AND l.storage_root_key=$2
          WHERE c.organization_id=$1 AND c.plate_normalized=$3`,
        [policy.organizationId, policy.storageRootKey, plateSearchKey(parseSourcePlateFolderName(folder.folderName).plate)])).rows
        if (candidates.length === 1 && !candidates[0].registered && candidates[0].workspace_ready
          && candidates[0].management_disposition !== 'removed'
          && (!candidates[0].is_archived || candidates[0].managed_archive === 'true' || candidates[0].management_disposition === 'recovery_requested')) row = candidates[0]
      }
      if (!row || pathKey(row.relative_path) === pathKey(folder.relativePath) && !workspaceIdentity?.previousSourceFolderId) continue
      try {
        if (row.operation_active) throw new Error('folder_relocation_operation_active')
        if (pathKey(row.relative_path) !== pathKey(folder.relativePath) && !await oldPathAbsent(row.relative_path)) throw new Error('source_previous_path_exists')
        const sourceFolderId = String(id)
        if (workspaceIdentity) {
          contentIdentity = await readWorkspaceFolderIdentity(pool, policy.organizationId, row.case_id, policy.storageRootKey, row.relative_path, workspaceIdentity.previousSourceFolderId === null, row.plate_correction_request_id, folder.relativePath)
        } else if (!registered.has(sourceFolderId)) {
          contentIdentity = await readTrackedFolderIdentity(pool, policy.organizationId, row.case_id, policy.storageRootKey, row.relative_path)
          contentIdentity.continuity = await trackedContinuity(folder, contentIdentity, row.relative_path)
        }
        seen.add(sourceFolderId)
        const observation = createHash('sha256').update(JSON.stringify([sourceFolderId, folder.relativePath, row.relative_path, row.location_version, contentIdentity?.manifestHash, contentIdentity?.continuity, workspaceIdentity])).digest('hex')
        if (previousMoves.get(sourceFolderId) !== observation) { previousMoves.set(sourceFolderId, observation); result.relocationSettling++; continue }
        const request = registered.get(row.source_folder_id)
        if (workspaceIdentity && row.plate_correction_request_id && request?.rename_folder && row.relative_path === folder.relativePath) {
          if (request.case_id !== row.case_id || request.plate_correction_request_id !== row.plate_correction_request_id || request.operation_active) throw new Error('source_changed')
          // Rename after the inventory snapshot has been validated against the original paths.
          recoveredRequests.set(row.plate_correction_request_id, { folder, sourceFolderId, workspaceId, content: contentIdentity })
          continue
        }
        if (workspaceIdentity?.previousSourceFolderId && (row.plate_correction_request_id || row.relative_path === folder.relativePath)) {
          if (!request || localProfile) throw new Error('folder_relocation_workspace_identity_required')
          await backupRecreatedFolder(request, folder, contentIdentity, sourceFolderId, folder.relativePath)
        }
        const plan = await planSourceFolderRelocation(pool, policy.organizationId, {
          storageRootKey: policy.storageRootKey, decision: `${policy.decision} Track verified source continuity and preserve all business records.`,
          bindings: [{ caseId: row.case_id, sourceFolderId, relativePath: folder.relativePath,
            expectedCaseVersion: row.case_version, expectedLifecycleStatus: row.lifecycle_status, physicallyClosed: folder.physicallyUnderKapali,
            previousLocation: { id: row.location_id, storageRootKey: policy.storageRootKey, relativePath: row.relative_path, version: row.location_version },
            ...(row.plate_correction_request_id ? { plateCorrectionRequestId: row.plate_correction_request_id } : {}),
            identity: workspaceIdentity ? { ...workspaceIdentity, manifestHash: contentIdentity.manifestHash } : contentIdentity ? { kind: 'tracked_files', manifestHash: contentIdentity.manifestHash,
              ...(contentIdentity.continuity ? { continuity: contentIdentity.continuity } : {}) } : { kind: 'registered' } }],
        })
        const applied = await applySourceFolderRelocation(pool, { organizationId: policy.organizationId, actorUserId: policy.actorUserId,
          requestId: 'automatic-relocation-' + observation.slice(0, 24) }, plan, plan.planHash, async () => {
          await safeDirectory(folder.relativePath)
          if (pathKey(row.relative_path) !== pathKey(folder.relativePath) && !await oldPathAbsent(row.relative_path)) throw new Error('source_previous_path_exists')
          const currentIds = await resolveIds([folder])
          if (String(currentIds.get(folder.relativePath)) !== sourceFolderId) throw new Error('source_changed')
          if (workspaceIdentity) {
            if (await readWorkspaceMarker(folder) !== workspaceId) throw new Error('source_changed')
            if (localProfile && workspaceIdentity.previousSourceFolderId !== null) throw new Error('folder_relocation_workspace_identity_required')
            if (!localProfile) await withConsistentPcloudDatabase(config.pcloudDatabasePath, cloud => {
              const oldId = workspaceIdentity.previousSourceFolderId
              if (oldId !== null && cloud.prepare('SELECT 1 FROM folder WHERE id=?').get(BigInt(oldId))) throw new Error('source_previous_path_exists')
              if (oldId === null && resolveFolderIdByRelativeDirParts(cloud, resolveTopLevelFolderId(cloud, config.topLevelFolderName), row.relative_path.split('/')) != null) throw new Error('source_previous_path_exists')
            })
            const current = await discoverPlateFolders(config.sourceRoot, discoveryOptions)
            let owners = 0
            for (const candidate of current) if (await readWorkspaceMarker(candidate) === workspaceId) owners++
            if (owners !== 1) throw new Error('source_changed')
          }
          if (contentIdentity) await verifyTrackedContents(folder, contentIdentity, row.relative_path)
          const active = await pool.query("SELECT 1 FROM case_file_operations WHERE organization_id=$1 AND case_id=$2 AND status NOT IN ('ready','failed','stale','cancelled') LIMIT 1", [policy.organizationId, row.case_id])
          if (active.rowCount) throw new Error('folder_relocation_operation_active')
        })
        result.relocated += applied.relocated
        if (row.plate_correction_request_id) recoveredRequests.set(row.plate_correction_request_id, 'completed')
        previousMoves.delete(sourceFolderId)
      } catch (error) {
        const code = error?.code === '23505' && error.constraint === 'folder_path_owner_unique' ? 'folder_relocation_location_in_use'
          : error?.code === 'ENOENT' ? 'source_changed' : error.message
        if (!expected.has(code)) throw error
        result.relocationDeferred++
        result.relocationIssues.push({ sourceFolderId: String(id), caseId: row.case_id, code })
      }
    }
    for (const id of previousMoves.keys()) if (!seen.has(id)) previousMoves.delete(id)
    return result
  }
  async function observe(folder, sourceFolderId) {
    const workspaceId = await readWorkspaceMarker(folder)
    let stableV1Identity, historicalFileHash
    if (folder.hasJson) {
      const sidecar = await readV1Sidecar(folder)
      historicalFileHash = sidecar.jsonHash
      if (sidecar.jsonParse?.ok) {
        const data = sidecar.jsonParse.data
        const identity = buildV1SourceIdentityMaterial({ caseKey: data.caseIdentity?.caseKey, createdAt: data.metadata?.createdAt })
        if (identity.ok) stableV1Identity = createHash('sha256').update(identity.material).digest('hex')
      }
    }
    const historicalPayloadAvailable = folder.hasJson || folder.hasTxt
    // This evidence covers source identity and sidecar state, not document completeness or type.
    const observationHash = createHash('sha256').update(JSON.stringify({ sourceFolderId, relativePath: folder.relativePath, hasJson: folder.hasJson, hasTxt: folder.hasTxt, historicalFileHash, workspaceId })).digest('hex')
    return { sourceFolderId, relativePath: folder.relativePath, historicalPayloadAvailable, observationHash, ...(stableV1Identity ? { stableV1Identity } : {}), ...(workspaceId ? { workspaceId } : {}) }
  }
  function sourceChanged(event, name) {
    if (event !== 'rename') return
    const parts = name?.toString().split(/[\\/]/) ?? []
    // Ignore document/photo activity below a case; only folder placement needs an inventory scan.
    if (parts.slice(0, -1).some(part => parseSourcePlateFolderName(part))) return
    changed = true
    wake?.()
  }
  function watchFailed(error) {
    if (!['ENOSYS', 'ENOTSUP', 'EINVAL', 'ENOENT', 'EACCES', 'EPERM', 'ENOSPC'].includes(error.code)) throw error
    watchErrorCode = error.code
    watcher?.close()
    watcher = undefined
  }
  try {
    if (!once) {
      try { watcher = watch(config.sourceRoot, { recursive: true }, sourceChanged); watcher.on('error', watchFailed) }
      catch (error) { watchFailed(error) }
    }
    do {
      if (signal?.aborted) break
      changed = false
      let settlingPending = false
      const scanStartedAt = new Date().toISOString()
      try {
        await safeDirectory('')
        // The scope limits new cases; a registered folder can move into another year/work group.
        if (config.trackRegisteredMoves && config.yearFolder !== undefined) await safeDirectory(config.yearFolder)
        const moveInventory = await discoverPlateFolders(config.sourceRoot, { ...discoveryOptions, yearFolder: config.trackRegisteredMoves ? undefined : config.yearFolder })
        const discovered = config.yearFolder === undefined ? moveInventory : moveInventory.filter(folder =>
          folder.relativePath.split('/')[0].toLocaleUpperCase('tr') === config.yearFolder.toLocaleUpperCase('tr'))
        const ids = await resolveIds(moveInventory)
        const cloudIds = [...ids.values()].filter(id => id !== null && id !== undefined).map(String)
        if (new Set(cloudIds).size !== cloudIds.length) throw new Error('automatic_folder_duplicate_inventory')
        const baseline = new Set(policy.baselineSourceFolderIds)
        const registered = new Map((await pool.query(`SELECT r.source_folder_id,c.id AS case_id,c.version AS case_version,c.lifecycle_status,
          l.id AS location_id,l.relative_path,l.version AS location_version,c.plate_normalized,
          CASE WHEN ${pendingPlateCorrection} THEN m.id END plate_correction_request_id,
          CASE WHEN ${pendingPlateCorrection} THEN ${plateCorrectionIssue} END plate_correction_issue,
          m.details->>'correctedPlate' AS corrected_plate,m.details->>'renameFolder'='true' AS rename_folder,
          EXISTS(SELECT 1 FROM case_file_operations o WHERE o.organization_id=c.organization_id AND o.case_id=c.id AND o.status NOT IN ('ready','failed','stale','cancelled')) AS operation_active
          FROM case_folder_registrations r JOIN cases c ON c.organization_id=r.organization_id AND c.id=r.case_id
          JOIN case_locations l ON l.organization_id=c.organization_id AND l.case_id=c.id AND l.storage_root_key=r.storage_root_key
          ${folderManagementJoin}
          WHERE r.organization_id=$1 AND r.storage_root_key=$2 AND coalesce(m.details->>'disposition','')<>'removed'
            AND (NOT c.is_archived OR ($3 AND (m.details->>'disposition'='recovery_requested' OR coalesce((
              SELECT a.details->>'managedArchive' FROM audit_events a WHERE a.organization_id=c.organization_id AND a.resource_id=c.id::text
                AND a.action='case.office_inventory_reconciled' ORDER BY a.occurred_at DESC,a.id DESC LIMIT 1),'false')='true')))`,
          [policy.organizationId, policy.storageRootKey, !!config.officeInventoryOnly])).rows.map(row => [row.source_folder_id, row]))
        const markers = new Map(), markerCounts = new Map()
        if (config.trackRegisteredMoves) for (const folder of moveInventory) {
          // A live registered cloud ID already proves ownership. Read markers only
          // for recreated/new identities; full uniqueness is rechecked before repair.
          if (registered.has(String(ids.get(folder.relativePath)))) continue
          const marker = await readWorkspaceMarker(folder)
          if (marker) { markers.set(folder.relativePath, marker); markerCounts.set(marker, (markerCounts.get(marker) ?? 0) + 1) }
        }
        const duplicateMarkers = new Set([...markerCounts].filter(([, count]) => count > 1).map(([marker]) => marker))
        const recoveredRequests = new Map()
        const moves = await reconcileMoves(moveInventory, ids, registered, markers, duplicateMarkers, recoveredRequests)
        const renaming = new Set([...recoveredRequests.values()].map(request => request.sourceFolderId))
        const observations = [], seen = new Set()
        let waitingForCloudIdentity = 0, settling = 0
        for (const folder of discovered) {
          if (signal?.aborted) break
          const id = ids.get(folder.relativePath)
          if (id === null || id === undefined) { waitingForCloudIdentity++; continue }
          const sourceFolderId = String(id)
          if (duplicateMarkers.has(markers.get(folder.relativePath))) continue
          if (baseline.has(sourceFolderId) || registered.has(sourceFolderId) || renaming.has(sourceFolderId)) continue
          const observed = await observe(folder, sourceFolderId)
          seen.add(sourceFolderId)
          // Two consistent observations allow pCloud/Windows to finish creating or naming a folder.
          if (previous.get(sourceFolderId) !== observed.observationHash) { previous.set(sourceFolderId, observed.observationHash); settling++; continue }
          observations.push(observed)
        }
        for (const id of previous.keys()) if (!seen.has(id)) previous.delete(id)
        const summary = await registerAutomaticFolders(pool, policy, observations, async folder => {
          const current = (await discoverPlateFolders(config.sourceRoot, discoveryOptions)).find(item => item.relativePath === folder.relativePath)
          if (!current) throw new Error('source_changed')
          const currentIds = await resolveIds([current])
          if (String(currentIds.get(current.relativePath)) !== folder.sourceFolderId
            || (await observe(current, folder.sourceFolderId)).observationHash !== folder.observationHash) throw new Error('source_changed')
        }, signal)
        let inventory = {}
        if (reconcileOfficeFolderInventory) {
          const complete = moveInventory.length > 0 && cloudIds.length === moveInventory.length
          const currentHash = complete ? inventoryHash(moveInventory, ids) : undefined
          if (complete && currentHash === previousInventoryHash && !signal?.aborted) {
            inventory = await reconcileOfficeFolderInventory(pool, policy, moveInventory.map(folder => ({
              relativePath: folder.relativePath, sourceFolderId: String(ids.get(folder.relativePath)),
            })), scanStartedAt, async () => {
              if (signal?.aborted) throw new Error('source_unavailable')
              await safeDirectory('')
              const current = await discoverPlateFolders(config.sourceRoot, discoveryOptions)
              const currentIds = await resolveIds(current)
              if (inventoryHash(current, currentIds) !== currentHash) throw new Error('source_changed')
            }, verifyStandaloneMove)
          } else inventory = { inventorySettling: true }
          previousInventoryHash = currentHash
        }
        let plateFoldersRenamed = 0
        const correctionIssues = []
        if (config.officeInventoryOnly && moveInventory.length && cloudIds.length === moveInventory.length) {
          const foldersById = new Map(moveInventory.map(folder => [String(ids.get(folder.relativePath)), folder]))
          const issues = new Map(moves.relocationIssues.map(issue => [issue.sourceFolderId, issue.code]))
          for (const [sourceId, row] of registered) {
            if (signal?.aborted || !row.plate_correction_request_id) continue
            const recovered = recoveredRequests.get(row.plate_correction_request_id)
            if (recovered === 'completed') continue
            const folder = recovered?.folder ?? foldersById.get(sourceId)
            const unchanged = folder && pathKey(folder.relativePath) === pathKey(row.relative_path)
            let reason = issues.get(sourceId) ?? issues.get(String(ids.get(row.relative_path))) ?? (!folder ? 'folder_relocation_cloud_identity_missing'
              : unchanged ? 'folder_relocation_plate_target_missing' : undefined)
            if (unchanged && row.rename_folder) {
              try { await renamePlateFolder(row, folder, recovered?.sourceFolderId ?? sourceId, recovered); plateFoldersRenamed++; continue }
              catch (error) {
                if (error.code === 'ENOENT') error = new Error('source_changed')
                if (!['source_changed','source_unavailable','source_previous_path_exists','folder_workspace_identity_ambiguous',
                  'folder_relocation_content_changed','folder_relocation_content_identity_required','folder_relocation_backup_failed',
                  'folder_relocation_plate_target_missing', 'folder_relocation_rename_conflict',
                  'folder_relocation_rename_failed','folder_relocation_plate_correction_stale','folder_relocation_operation_active',
                  'folder_relocation_plate_in_use','folder_relocation_location_in_use'].includes(error.message)) throw error
                reason = error.message
                if (recovered) {
                  moves.relocationDeferred++
                  moves.relocationIssues.push({sourceFolderId:recovered.sourceFolderId,code:reason})
                }
              }
            }
            if (!reason) continue
            correctionIssues.push({ caseId: row.case_id, code: reason })
            if (reason !== row.plate_correction_issue) await audit.record(pool, {
              organizationId: policy.organizationId, actorUserId: policy.actorUserId,
              action: 'case.plate_correction_deferred', entityType: 'case', entityId: row.case_id,
              details: { correctionRequestId: row.plate_correction_request_id, reason },
            })
          }
        }
        settlingPending = !!(settling || moves.relocationSettling || inventory.inventorySettling || plateFoldersRenamed)
        if (Date.now() - lastIntegrityCheck >= 300_000) {
          visibilityIntegrity = await inspectCaseListIntegrity(pool, policy.organizationId)
          lastIntegrityCheck = Date.now()
        }
        // A replacement can fail registration, relocation and inventory in the same scan.
        // Associate by verified record or observed folder, never by plate alone.
        const issues = [...(inventory.inventoryIssues ?? []), ...moves.relocationIssues, ...summary.issues, ...correctionIssues]
        const owners = new Map([...registered].map(([id, row]) => [id, row.case_id]))
        for (const issue of issues) if (issue.caseId && issue.sourceFolderId && !owners.has(issue.sourceFolderId)) {
          owners.set(issue.sourceFolderId, issue.caseId)
        }
        const folders = new Map()
        for (const folder of discovered) {
          const id = ids.get(folder.relativePath)
          const sourceFolderId = id == null ? 'waiting-' + createHash('sha256').update(folder.relativePath).digest('hex') : String(id)
          folders.set(sourceFolderId, folder.parsedName.plate)
          if (id == null) issues.push({ sourceFolderId, code: 'folder_relocation_cloud_identity_missing' })
        }
        const alerts = new Map()
        for (const { sourceFolderId, caseId = owners.get(sourceFolderId), code } of issues) {
          const key = caseId ?? sourceFolderId
          if (!alerts.has(key)) alerts.set(key, { caseId, sourceFolderId, plate: folders.get(sourceFolderId), codes: [] })
          const item = alerts.get(key)
          if (!item.codes.includes(code)) item.codes.push(code)
        }
        if (!settlingPending && !signal?.aborted) await completeFolderChecks(pool, policy, scanStartedAt, {
          repaired: moves.relocated + (inventory.restored ?? 0) + (inventory.releasedMoves ?? 0),
          remaining: alerts.size,
        })
        if (signal?.aborted) break
        await saveStatus({ status: alerts.size || visibilityIntegrity?.status !== 'PASS' ? 'ATTENTION' : 'PASS', ...summary, ...moves, ...inventory, visibilityIntegrity,
          scanDurationMs: Date.now() - Date.parse(scanStartedAt),
          discovered: discovered.length, registeredMoveScanFolders: config.trackRegisteredMoves ? moveInventory.length : 0,
          waitingForCloudIdentity, settling, plateFoldersRenamed, watching: !!watcher, ...(watchErrorCode ? { watchErrorCode } : {}), sourceReadOnly: plateFoldersRenamed === 0, defaultCaseType: null }, [...alerts.values()], settlingPending)
      } catch (error) {
        previousInventoryHash = undefined
        // Inventory verifiers raise these expected source races as Error(message).
        const sourceCode = ['source_unavailable', 'source_changed'].includes(error?.message) ? error.message : undefined
        const diagnosticCode = error?.safeCode ?? error?.code ?? sourceCode ?? 'automatic_folder_cycle_failed'
        await saveStatus({ status: 'BLOCKED', code: /^[a-z0-9_]+$/i.test(diagnosticCode) ? diagnosticCode : 'automatic_folder_cycle_failed',
          errorType: error?.name ?? 'Error', sourceReadOnly: true })
        // Preserve local diagnostics without logging arbitrary exception messages that may contain secrets.
        const recoverable = ['ENOENT', 'EACCES', 'EPERM', 'EBUSY', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', '57P01', '53300',
          'PCLOUD_LOCAL_DATABASE_NOT_FOUND', 'PCLOUD_TOP_LEVEL_FOLDER_NOT_FOUND', 'PCLOUD_DATABASE_SNAPSHOT_UNSTABLE', 'source_unavailable', 'source_changed'].includes(diagnosticCode)
        if (once || !recoverable) throw new Error('automatic_folder_cycle_failed', { cause: error })
      }
      if (once || signal?.aborted) break
      await new Promise(resolveWait => {
        let eventTimer, requestTimer, finished = false
        const finish = () => {
          if (finished) return
          finished = true
          clearTimeout(timer); clearTimeout(eventTimer); clearTimeout(requestTimer)
          wake = undefined; signal?.removeEventListener('abort', finish); resolveWait()
        }
        const checkForRequest = async () => {
          try {
            if (await hasFolderCheckRequestedDuringScan(pool, policy.organizationId, scanStartedAt)) finish()
          } catch {
            // The regular scan still runs and reports the database error if it persists.
          }
          if (!finished) requestTimer = setTimeout(checkForRequest, OPERATOR_CHECK_POLL_MS)
        }
        // One prompt confirmation per observation; a persistently incomplete cloud
        // inventory returns to the normal cadence instead of rescanning every second.
        const prompt = changed || (settlingPending && !confirming)
        confirming = prompt
        const timer = setTimeout(finish, prompt ? Math.min(SETTLE_MS, config.intervalMs) : config.intervalMs)
        if (!prompt) requestTimer = setTimeout(checkForRequest, OPERATOR_CHECK_POLL_MS)
        wake = () => { if (!eventTimer) eventTimer = setTimeout(finish, SETTLE_MS) }
        signal?.addEventListener('abort', finish, { once: true })
        if (signal?.aborted) finish()
      })
    } while (!signal?.aborted)
  } finally { watcher?.close(); await pool.end() }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const abort = new AbortController()
  process.once('SIGINT', () => abort.abort())
  process.once('SIGTERM', () => abort.abort())
  startAutomaticFolderDiscovery(process.argv[2], { once: process.argv.includes('--once'), signal: abort.signal, onStatus: text => console.log(text) })
    .catch(() => { console.error('automatic_folder_discovery_failed'); process.exitCode = 1 })
}
