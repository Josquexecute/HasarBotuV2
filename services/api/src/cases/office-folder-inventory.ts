import { createHash } from 'node:crypto'
import type pg from 'pg'
import { relativePathSchema } from '@hasarbotu/contracts'
import { normalizeCaseStage, parseSourcePlateFolderName, plateSearchKey } from '@hasarbotu/domain'
import { createAuditService } from '../audit/service.js'
import { automaticFolderPolicySchema, type AutomaticFolderPolicy } from './automatic-folder-registration.js'
import { folderManagementJoin, pendingPlateCorrection } from './folder-management-store.js'

export interface OfficeFolderObservation {
  relativePath: string
  sourceFolderId: string
}
// Match the folder ownership guard; Turkish casing splits Windows paths such as Ekim/EKIM.
const key = (path: string) => path.normalize('NFC').toUpperCase().normalize('NFC')

/** Explicit office-only policy: reconcile observed placement, retain every business/child record. */
export async function reconcileOfficeFolderInventory(pool: pg.Pool, input: AutomaticFolderPolicy,
  folders: readonly OfficeFolderObservation[], scanStartedAt: string, verifyInventory: () => Promise<void>) {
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
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`folder-registration:${policy.organizationId}:${policy.storageRootKey}`])
    if (!(await client.query(`SELECT 1 FROM users u WHERE u.organization_id=$1 AND u.id=$2 AND u.status='active'
      AND EXISTS(SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=u.id AND r.code='admin') FOR SHARE OF u`,
    [policy.organizationId, policy.actorUserId])).rowCount) throw new Error('folder_admin_required')
    if (!(await client.query('SELECT 1 FROM storage_roots WHERE organization_id=$1 AND root_key=$2 AND is_active',
      [policy.organizationId, policy.storageRootKey])).rowCount) throw new Error('folder_active_root_required')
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
    const result = { archived: 0, restored: 0, statusUpdated: 0, inventoryDeferred: 0 }
    const registeredOwners = new Map((await client.query(`SELECT source_folder_id,case_id FROM case_folder_registrations
      WHERE organization_id=$1 AND storage_root_key=$2`, [policy.organizationId, policy.storageRootKey])).rows.map(r => [r.source_folder_id, r.case_id]))
    const audit = createAuditService()
    for (const row of rows) {
      // Only this reconciler's archives may be automatically restored.
      if (row.management_disposition === 'removed'
        || row.is_archived && !row.previous_inventory?.managedArchive && row.management_disposition !== 'recovery_requested') continue
      if (row.correction_pending || row.correction_applied && row.verification_status !== 'verified') {
        result.inventoryDeferred++
        continue
      }
      const observed = row.relative_path ? byPath.get(key(row.relative_path)) : undefined
      if (observed && (!row.source_folder_id || row.source_folder_id !== observed.sourceFolderId
        || registeredOwners.get(observed.sourceFolderId) !== row.id)) {
        result.inventoryDeferred++
        const reason = row.source_folder_id ? 'folder_identity_mismatch' : 'folder_identity_unproven'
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
        result.inventoryDeferred++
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
        result.inventoryDeferred++
        continue
      }
      const archived = !present
      const closed = present && observed.relativePath.split('/').slice(0, -1).some(p => p.toLocaleUpperCase('tr').startsWith('KAPALI'))
      const status = present ? (closed ? 'closed' : 'open') : row.lifecycle_status
      const changedStatus = status !== row.lifecycle_status
      if (archived === row.is_archived && !changedStatus) continue
      if (row.operation_active) { result.inventoryDeferred++; continue }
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
    // An externally completed move can leave an old failed saga reserving its
    // destination forever. Release only after the same registered cloud identity
    // and verified location agree with the intended lifecycle placement.
    const failed = (await client.query(`SELECT fo.id,fo.case_id,fo.failure_reason_code,fo.active_job_id,
      l.relative_path,r.source_folder_id FROM case_file_operations fo
      JOIN case_lifecycle_operations lo ON lo.linked_file_operation_id=fo.id
      JOIN cases c ON c.id=fo.case_id AND c.organization_id=fo.organization_id
      JOIN case_locations l ON l.case_id=c.id AND l.organization_id=c.organization_id
      JOIN case_folder_registrations r ON r.case_id=c.id AND r.organization_id=c.organization_id
      WHERE fo.organization_id=$1 AND fo.status='failed' AND lo.status='failed' AND NOT c.is_archived
        AND c.lifecycle_status=lo.target_lifecycle_status
        AND lo.approved_at IS NOT NULL AND fo.manifest_hash IS NULL AND fo.finalized_at IS NULL
        AND l.verification_status='verified' AND l.storage_root_key=$2
        AND fo.destination_storage_root_key=l.storage_root_key AND fo.destination_relative_path=l.relative_path
        AND r.storage_root_key=l.storage_root_key AND r.source_relative_path=l.relative_path
        AND EXISTS(SELECT 1 FROM jobs j WHERE j.id=fo.active_job_id AND j.organization_id=fo.organization_id
          AND j.target_type='file_operation' AND j.target_id=fo.id AND j.target_version=fo.version AND j.status='dead_letter')
        AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.target_type='file_operation' AND j.target_id=fo.id AND j.status IN ('pending','leased'))
      FOR UPDATE OF fo`, [policy.organizationId, policy.storageRootKey])).rows
    for (const operation of failed) {
      if (byPath.get(key(operation.relative_path))?.sourceFolderId !== operation.source_folder_id) continue
      await client.query(`UPDATE case_file_operations SET status='stale',failure_reason_code='verified_external_relocation',
        version=version+1,updated_at=now() WHERE id=$1`, [operation.id])
      await audit.record(client, { organizationId: policy.organizationId, actorUserId: policy.actorUserId,
        requestId: 'office-inventory-' + scanStartedAt, action: 'file_operation.externally_reconciled',
        entityType: 'case_file_operation', entityId: operation.id,
        details: { caseId: operation.case_id, previousErrorCode: operation.failure_reason_code, previousJobId: operation.active_job_id,
          relativePath: operation.relative_path, sourceFolderId: operation.source_folder_id, failedHistoryPreserved: true } })
    }
    await client.query('COMMIT')
    return result
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}
