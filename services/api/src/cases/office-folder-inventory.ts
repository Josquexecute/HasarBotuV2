import { createHash } from 'node:crypto'
import type pg from 'pg'
import { idSchema, relativePathSchema, type CaseFolderIdentity } from '@hasarbotu/contracts'
import { normalizeCaseStage, parseSourcePlateFolderName, plateSearchKey } from '@hasarbotu/domain'
import { createAuditService } from '../audit/service.js'
import { withTransaction } from '../db/executor.js'
import { caseFolderIdentitySql } from '../storage/folder-identity.js'
import { automaticFolderPolicySchema, type AutomaticFolderPolicy } from './automatic-folder-registration.js'
import { activeFolderOperations, folderManagementJoin, pendingPlateCorrection } from './folder-management-store.js'

export interface OfficeFolderObservation {
  relativePath: string
  sourceFolderId: string
}
// Match the folder ownership guard; Turkish casing splits Windows paths such as Ekim/EKIM.
const key = (path: string) => path.normalize('NFC').toUpperCase().normalize('NFC')

async function lockOfficeScope(client: pg.PoolClient, policy: AutomaticFolderPolicy) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`folder-registration:${policy.organizationId}:${policy.storageRootKey}`])
  if (!(await client.query(`SELECT 1 FROM users u WHERE u.organization_id=$1 AND u.id=$2 AND u.status='active'
    AND EXISTS(SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=u.id AND r.code='admin') FOR SHARE OF u`,
  [policy.organizationId, policy.actorUserId])).rowCount) throw new Error('folder_admin_required')
  if (!(await client.query('SELECT 1 FROM storage_roots WHERE organization_id=$1 AND root_key=$2 AND is_active FOR SHARE',
    [policy.organizationId, policy.storageRootKey])).rowCount) throw new Error('folder_active_root_required')
}

/** Explicit office-only policy: reconcile observed placement, retain every business/child record. */
export async function reconcileOfficeFolderInventory(pool: pg.Pool, input: AutomaticFolderPolicy,
  folders: readonly OfficeFolderObservation[], scanStartedAt: string, verifyInventory: () => Promise<void>,
  verifyStandaloneMove?: VerifyMove) {
  const policy = automaticFolderPolicySchema.parse(input)
  if (!Number.isFinite(Date.parse(scanStartedAt)) || !folders.length) throw new Error('office_inventory_incomplete')
  const byPath = new Map<string, OfficeFolderObservation>()
  const byPlate = new Map<string, OfficeFolderObservation[]>()
  const byIdentity = new Map<string, OfficeFolderObservation>()
  for (const folder of folders) {
    relativePathSchema.parse(folder.relativePath)
    if (!/^\d{4} OFİS\//u.test(folder.relativePath.normalize('NFC').toLocaleUpperCase('tr')) || !/^\d+$/u.test(folder.sourceFolderId)
      || !parseSourcePlateFolderName(folder.relativePath.split('/').at(-1)!)
      || byPath.has(key(folder.relativePath)) || byIdentity.has(folder.sourceFolderId)) throw new Error('office_inventory_invalid')
    byPath.set(key(folder.relativePath), folder)
    const plate = plateSearchKey(parseSourcePlateFolderName(folder.relativePath.split('/').at(-1)!)!.plate)
    byPlate.set(plate, [...(byPlate.get(plate) ?? []), folder])
    byIdentity.set(folder.sourceFolderId, folder)
  }
  await verifyInventory()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await lockOfficeScope(client, policy)
    const rows = (await client.query(`SELECT c.id,c.plate_normalized,c.is_archived,c.lifecycle_status,c.workflow_stage,c.version,
      l.relative_path,l.verification_status,r.source_folder_id,m.details->>'disposition' management_disposition,
      ${pendingPlateCorrection} AS correction_pending,
      (m.details->>'action'='correct_plate' AND m.details->>'correctedPlateNormalized'=c.plate_normalized) AS correction_applied,
      w.status AS workspace_status,
      (l.id IS NULL AND r.case_id IS NULL AND w.id IS NULL AND EXISTS(
        SELECT 1 FROM audit_events a WHERE a.organization_id=c.organization_id AND a.resource_type='case'
          AND a.resource_id=c.id::text AND a.action='case.created' AND a.actor_user_id IS NOT NULL
          AND a.details->>'source' IS NULL
      ) AND NOT EXISTS(SELECT 1 FROM case_location_history h WHERE h.organization_id=c.organization_id AND h.case_id=c.id)) AS awaiting_first_folder,
      (SELECT a.details FROM audit_events a WHERE a.organization_id=c.organization_id AND a.resource_id=c.id::text
        AND a.action='case.office_inventory_reconciled' ORDER BY a.occurred_at DESC,a.id DESC LIMIT 1) previous_inventory,
      (SELECT a.details FROM audit_events a WHERE a.organization_id=c.organization_id AND a.resource_id=c.id::text
        AND a.action='case.office_inventory_deferred' ORDER BY a.occurred_at DESC,a.id DESC LIMIT 1) previous_deferred,
      (EXISTS(SELECT 1 FROM case_file_operations o WHERE o.organization_id=c.organization_id AND o.case_id=c.id
        AND o.status NOT IN ('ready','failed','stale','cancelled')) OR
       EXISTS(SELECT 1 FROM case_lifecycle_operations o WHERE o.organization_id=c.organization_id AND o.case_id=c.id
        AND o.status NOT IN ('blocked','closed','reopened','failed','stale','cancelled')) OR
       EXISTS(SELECT 1 FROM field_photo_uploads o WHERE o.organization_id=c.organization_id AND o.case_id=c.id AND o.status='processing' AND o.lease_expires_at>now()) OR
       (w.id IS NOT NULL AND w.status NOT IN ('ready','failed','stale','cancelled'))) operation_active
      FROM cases c LEFT JOIN case_locations l ON l.organization_id=c.organization_id AND l.case_id=c.id
      LEFT JOIN case_workspace_provisionings w ON w.organization_id=c.organization_id AND w.case_id=c.id
      LEFT JOIN case_folder_registrations r ON r.organization_id=c.organization_id AND r.case_id=c.id
      ${folderManagementJoin}
      WHERE c.organization_id=$1 AND c.created_at<$3::timestamptz
        AND (l.storage_root_key=$2 OR l.id IS NULL) FOR UPDATE OF c`, [policy.organizationId, policy.storageRootKey, scanStartedAt])).rows
    const inventoryIssues: { caseId: string; code: string; sourceFolderId?: string }[] = []
    const result = { archived: 0, restored: 0, statusUpdated: 0, inventoryIssues }
    const registeredOwners = new Map((await client.query(`SELECT source_folder_id,case_id FROM case_folder_registrations
      WHERE organization_id=$1 AND storage_root_key=$2`, [policy.organizationId, policy.storageRootKey])).rows.map(r => [r.source_folder_id, r.case_id]))
    const audit = createAuditService()
    for (const row of rows) {
      // Only this reconciler's archives may be automatically restored.
      if (row.management_disposition === 'removed'
        || row.is_archived && !row.previous_inventory?.managedArchive && row.management_disposition !== 'recovery_requested') continue
      if (row.correction_pending || row.correction_applied && row.verification_status !== 'verified') {
        inventoryIssues.push({ caseId: row.id, code: row.correction_pending ? 'plate_correction_pending' : 'location_unverified' })
        continue
      }
      const observed = row.relative_path ? byPath.get(key(row.relative_path)) : undefined
      if (observed && (!row.source_folder_id || row.source_folder_id !== observed.sourceFolderId
        || registeredOwners.get(observed.sourceFolderId) !== row.id)) {
        const reason = row.source_folder_id ? 'folder_identity_mismatch' : 'folder_identity_unproven'
        inventoryIssues.push({ caseId: row.id, code: reason, sourceFolderId: observed.sourceFolderId })
        const evidenceDigest = createHash('sha256').update(JSON.stringify([reason, row.source_folder_id, observed.sourceFolderId])).digest('hex')
        if (row.previous_deferred?.evidenceDigest !== evidenceDigest || row.previous_deferred?.caseVersion !== row.version) {
          await audit.record(client, { organizationId: policy.organizationId, actorUserId: policy.actorUserId,
            requestId: 'office-inventory-' + scanStartedAt, action: 'case.office_inventory_deferred', entityType: 'case', entityId: row.id,
            details: { reason, evidenceDigest, caseVersion: row.version, visibilityPreserved: true } })
        }
        continue
      }
      const present = observed !== undefined
      // A failed identity check during a move is not evidence that the case was
      // deleted. Keep its visibility until relocation can be independently proved.
      // Never bind, restore or expose another case using a plate match alone.
      // A renamed pCloud folder can still exist under a different plate. Only defer the decision here.
      const registeredFolder = byIdentity.get(row.source_folder_id)
      const relocationCandidates = present ? [] : registeredFolder ? [registeredFolder] : (byPlate.get(row.plate_normalized) ?? []).filter(folder =>
        key(folder.relativePath) !== key(row.relative_path ?? '')
        && (!registeredOwners.has(folder.sourceFolderId) || registeredOwners.get(folder.sourceFolderId) === row.id))
      if (relocationCandidates.length > 0) {
        inventoryIssues.push({ caseId: row.id, code: row.operation_active ? 'folder_relocation_operation_active' : 'relocation_identity_unresolved',
          ...(registeredFolder ? { sourceFolderId: registeredFolder.sourceFolderId } : {}) })
        if (row.operation_active) continue
        const evidenceDigest = createHash('sha256').update(JSON.stringify(relocationCandidates
          .map(folder => [key(folder.relativePath), folder.sourceFolderId]).sort((a, b) => a[0]!.localeCompare(b[0]!)))).digest('hex')
        if (row.previous_deferred?.evidenceDigest !== evidenceDigest || row.previous_deferred?.caseVersion !== row.version) {
          await audit.record(client, { organizationId: policy.organizationId, actorUserId: policy.actorUserId,
            requestId: 'office-inventory-' + scanStartedAt, action: 'case.office_inventory_deferred', entityType: 'case', entityId: row.id,
            details: { reason: 'relocation_identity_unresolved', candidateCount: relocationCandidates.length,
              evidenceDigest, caseVersion: row.version, previousArchived: row.is_archived, visibilityPreserved: true } })
        }
        continue
      }
      // Before the first assignment there is no prior folder to lose. A failed plan must remain retryable.
      if (!present && !row.is_archived && !row.source_folder_id && (row.workspace_status === 'ready'
        || row.awaiting_first_folder || !row.relative_path && row.workspace_status === 'failed')) {
        inventoryIssues.push({ caseId: row.id, code: 'folder_not_assigned' })
        continue
      }
      const archived = !present
      const closed = present && observed.relativePath.split('/').slice(0, -1).some(p => p.toLocaleUpperCase('tr').startsWith('KAPALI'))
      const status = present ? (closed ? 'closed' : 'open') : row.lifecycle_status
      const changedStatus = status !== row.lifecycle_status
      if (archived === row.is_archived && !changedStatus) continue
      if (row.operation_active) { inventoryIssues.push({ caseId: row.id, code: 'folder_relocation_operation_active' }); continue }
      const previousStage = row.previous_inventory?.openStage
      const openStage = row.workflow_stage === 'closed' ? (typeof previousStage === 'string' ? previousStage : 'new_notification') : row.workflow_stage
      const stage = changedStatus ? (closed ? 'closed' : normalizeCaseStage(openStage)) : row.workflow_stage
      await client.query(`UPDATE cases SET is_archived=$1,lifecycle_status=$2,workflow_stage=$3,version=version+1,updated_at=now()
        WHERE organization_id=$4 AND id=$5`, [archived, status, stage, policy.organizationId, row.id])
      await audit.record(client, { organizationId: policy.organizationId, actorUserId: policy.actorUserId,
        requestId: 'office-inventory-' + scanStartedAt, action: 'case.office_inventory_reconciled', entityType: 'case', entityId: row.id,
        details: { decision: policy.decision, managedArchive: archived, reason: present ? 'verified_office_placement' : 'outside_or_missing_office_folder',
          relativePath: row.relative_path, sourceFolderId: observed?.sourceFolderId ?? row.source_folder_id,
          previousStatus: row.lifecycle_status, status, previousStage: row.workflow_stage, openStage,
          previousArchived: row.is_archived, fromVersion: row.version, toVersion: row.version + 1,
          closureTimeUnknown: changedStatus && closed, childRecordsPreserved: true } })
      if (archived) result.archived++
      else if (row.is_archived) result.restored++
      if (changedStatus) result.statusUpdated++
    }
    const releasedMoves = await releaseVerifiedMoves(client, policy, 'office-inventory-' + scanStartedAt, async move => {
      if (byPath.get(key(move.relative_path))?.sourceFolderId !== move.source_folder_id) return false
      if (move.standalone_source === null) return true
      if (!verifyStandaloneMove || byPath.has(key(move.standalone_source))) return false
      return verifyStandaloneMove(move)
    })
    await client.query('COMMIT')
    return { ...result, inventoryDeferred: inventoryIssues.length, releasedMoves }
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}

type Move = {
  id: string
  case_id: string
  failure_reason_code: string
  active_job_id: string
  relative_path: string
  source_folder_id: string
  standalone_source: string | null
  identity: CaseFolderIdentity
}
type VerifyMove = (move: Move) => Promise<boolean>
type MoveSelection = { caseId: string; operationId: string; caseVersion: number; locationVersion: number }

// A verified source and an absent destination permit discarding a failed plan,
// never approving it. A past move already at its target may only release its lock.
export async function releaseInterruptedPlan(pool: pg.Pool, policy: AutomaticFolderPolicy, requestId: string,
  selected: MoveSelection, verify: (move: {
    other: string; folder: string; sourceId: string; identity: CaseFolderIdentity; backup: unknown
  }) => Promise<boolean>) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query("SET LOCAL lock_timeout='4s'")
    await lockOfficeScope(client, policy)
    const row = (await client.query(`SELECT o.id, f.failure_reason_code, f.active_job_id, l.relative_path AS folder,
      r.source_folder_id AS "sourceId", ${caseFolderIdentitySql} AS identity,
      CASE WHEN l.relative_path=f.source_relative_path THEN f.destination_relative_path ELSE f.source_relative_path END AS other,
      jsonb_build_object('file',to_jsonb(f),'plan',to_jsonb(o),'location',to_jsonb(l),'jobStatus',j.status) AS backup
      FROM cases c JOIN case_locations l ON l.organization_id=c.organization_id AND l.case_id=c.id
      JOIN case_folder_registrations r ON r.organization_id=c.organization_id AND r.case_id=c.id AND r.source_relative_path=l.relative_path
      JOIN case_file_operations f ON f.organization_id=c.organization_id AND f.case_id=c.id AND f.id=$4
      JOIN case_lifecycle_operations o ON o.organization_id=c.organization_id AND o.case_id=c.id AND o.linked_file_operation_id=f.id
      JOIN jobs j ON j.id=f.active_job_id AND j.organization_id=c.organization_id AND j.target_type='file_operation'
        AND j.target_id=f.id AND j.target_version=f.version
      ${folderManagementJoin}
      WHERE c.organization_id=$1 AND l.storage_root_key=$2 AND c.id=$3 AND c.version=$5 AND l.version=$6
        AND NOT c.is_archived AND l.verification_status='verified' AND r.storage_root_key=l.storage_root_key
        AND f.source_storage_root_key=l.storage_root_key AND f.destination_storage_root_key=l.storage_root_key
        AND f.operation_type='rename_case_workspace' AND f.strategy='atomic_rename' AND f.expected_location_id=l.id
        AND f.source_relative_path=o.source_relative_path AND f.destination_relative_path=o.destination_relative_path
        AND f.source_relative_path<>f.destination_relative_path AND f.manifest_hash IS NULL AND f.finalized_at IS NULL
        AND f.file_lock IS NULL AND f.approved_at IS NOT NULL AND o.approved_at IS NOT NULL
        AND f.status=o.status AND f.failure_reason_code=o.failure_reason_code AND f.failure_reason_code=j.last_error_code
        AND ((l.relative_path=f.source_relative_path AND c.lifecycle_status<>o.target_lifecycle_status AND j.status='dead_letter'
              AND o.expected_case_version=c.version AND f.expected_location_version=l.version AND o.expected_location_version=l.version
              AND ((f.status='manual_recovery_required' AND f.failure_reason_code='source_evidence_missing' AND f.cleanup_state='blocked')
                OR (f.status='failed' AND f.failure_reason_code IN ('case_not_fresh','case_content_conflict') AND f.cleanup_state='not_required')))
          OR (l.relative_path=f.destination_relative_path AND c.lifecycle_status=o.target_lifecycle_status AND j.status='failed'
              AND f.expected_location_version<l.version AND f.status='failed' AND f.failure_reason_code='source_missing' AND f.cleanup_state='not_required'))
        AND NOT coalesce(${pendingPlateCorrection},false) AND coalesce(m.details->>'disposition','')<>'removed'
        AND NOT EXISTS (SELECT 1 FROM jobs a WHERE a.organization_id=c.organization_id AND a.target_id=f.id AND a.status IN ('pending','leased'))
        AND NOT EXISTS (SELECT 1 FROM field_photo_uploads u WHERE u.organization_id=c.organization_id AND u.case_id=c.id AND u.status IN ('receiving','queued','processing'))
        AND NOT EXISTS (SELECT 1 FROM case_workspace_provisionings w WHERE w.organization_id=c.organization_id AND w.case_id=c.id AND w.status NOT IN ('ready','failed','stale','cancelled'))
        AND NOT EXISTS (SELECT 1 FROM case_lifecycle_operations a WHERE a.organization_id=c.organization_id AND a.case_id=c.id AND a.id<>o.id AND a.status NOT IN ('failed','stale','blocked','closed','reopened','cancelled'))
      FOR UPDATE OF c,l,r,f,o,j`, [policy.organizationId,policy.storageRootKey,selected.caseId,selected.operationId,
      selected.caseVersion,selected.locationVersion])).rows[0]
    if (!row?.identity || !await verify(row)) { await client.query('ROLLBACK'); return false }
    await client.query("UPDATE case_file_operations SET status='stale',version=version+1,updated_at=now() WHERE id=$1",[selected.operationId])
    await client.query("UPDATE case_lifecycle_operations SET status='stale',version=version+1,updated_at=now() WHERE id=$1",[row.id])
    await createAuditService().record(client, { organizationId: policy.organizationId, actorUserId: policy.actorUserId,
      action: 'case_lifecycle.interrupted_plan_retired', entityType: 'case_lifecycle_operation', entityId: row.id, requestId,
      details: { caseId: selected.caseId, fileOperationId: selected.operationId, jobId: row.active_job_id,
        previousErrorCode: row.failure_reason_code, sourceAndAgentVerified: true, documentsPreserved: true } })
    await client.query('COMMIT')
    return true
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}

// A manual move can leave a failed operation reserving the case. Only the
// reservation changes. The job, failed lifecycle and documents remain intact.
async function releaseVerifiedMoves(client: pg.PoolClient, policy: AutomaticFolderPolicy, requestId: string,
  verify: VerifyMove, selected?: MoveSelection) {
  const failed = (await client.query<Move>(`SELECT fo.id,fo.case_id,fo.failure_reason_code,fo.active_job_id,
      ${caseFolderIdentitySql} AS identity,
      l.relative_path,r.source_folder_id,CASE WHEN lo.id IS NULL THEN fo.source_relative_path END standalone_source
      FROM case_file_operations fo
      LEFT JOIN case_lifecycle_operations lo ON lo.linked_file_operation_id=fo.id
      JOIN jobs j ON j.id=fo.active_job_id AND j.organization_id=fo.organization_id
        AND j.target_type='file_operation' AND j.target_id=fo.id AND j.target_version=fo.version
      JOIN cases c ON c.id=fo.case_id AND c.organization_id=fo.organization_id
      JOIN case_locations l ON l.case_id=c.id AND l.organization_id=c.organization_id
      JOIN case_folder_registrations r ON r.case_id=c.id AND r.organization_id=c.organization_id
      ${folderManagementJoin}
      WHERE fo.organization_id=$1 AND fo.status='failed' AND NOT c.is_archived
        AND fo.manifest_hash IS NULL AND fo.finalized_at IS NULL
        AND l.verification_status='verified' AND l.storage_root_key=$2
        AND fo.destination_storage_root_key=l.storage_root_key AND fo.destination_relative_path=l.relative_path
        AND r.storage_root_key=l.storage_root_key AND r.source_relative_path=l.relative_path
        ${selected ? 'AND c.id=$3 AND fo.id=$4 AND c.version=$5 AND l.version=$6 AND lo.id IS NULL' : ''}
        AND ((lo.status='failed' AND lo.approved_at IS NOT NULL AND c.lifecycle_status=lo.target_lifecycle_status AND j.status='dead_letter')
          OR (lo.id IS NULL AND fo.operation_type='move_case_workspace' AND fo.approved_at IS NOT NULL
            AND fo.strategy='atomic_rename' AND fo.cleanup_state='not_required' AND fo.source_storage_root_key=l.storage_root_key
            AND fo.expected_location_id=l.id AND fo.expected_location_version<l.version
            AND fo.file_lock IS NULL AND NOT ${activeFolderOperations}
            AND NOT coalesce(${pendingPlateCorrection},false) AND coalesce(m.details->>'disposition','')<>'removed'
            AND fo.failure_reason_code='source_missing' AND j.status='failed' AND j.last_error_code='source_missing'))
        AND NOT EXISTS(SELECT 1 FROM jobs active WHERE active.target_type='file_operation' AND active.target_id=fo.id AND active.status IN ('pending','leased'))
      FOR UPDATE OF c,fo,j,l,r`, [policy.organizationId, policy.storageRootKey,
    ...(selected ? [selected.caseId, selected.operationId, selected.caseVersion, selected.locationVersion] : [])])).rows
  let released = 0
  const audit = createAuditService()
  for (const move of failed) {
    if (!await verify(move)) continue
    await client.query(`UPDATE case_file_operations SET status='stale',failure_reason_code='verified_external_relocation',
      version=version+1,updated_at=now() WHERE id=$1`, [move.id])
    await audit.record(client, { organizationId: policy.organizationId, actorUserId: policy.actorUserId,
      requestId, action: 'file_operation.externally_reconciled', entityType: 'case_file_operation', entityId: move.id,
      details: { caseId: move.case_id, previousErrorCode: move.failure_reason_code, previousJobId: move.active_job_id,
        relativePath: move.relative_path, sourceFolderId: move.source_folder_id, failedHistoryPreserved: true } })
    released++
  }
  return released
}

/** Office Control only verifies the selected move; it never runs a partial inventory. */
export async function reconcileOfficeMove(pool: pg.Pool, input: AutomaticFolderPolicy, requestId: string,
  selected: MoveSelection, verify: VerifyMove) {
  const policy = automaticFolderPolicySchema.parse(input)
  idSchema.parse(selected.caseId)
  idSchema.parse(selected.operationId)
  return withTransaction(pool, async client => {
    await client.query("SET LOCAL lock_timeout='3s'")
    await lockOfficeScope(client, policy)
    const locked = await client.query('SELECT 1 FROM cases WHERE organization_id=$1 AND id=$2 AND version=$3 FOR UPDATE',
      [policy.organizationId, selected.caseId, selected.caseVersion])
    if (!locked.rowCount) return false
    return await releaseVerifiedMoves(client, policy, requestId, verify, selected) === 1
  })
}
