import type pg from 'pg'
import { uuidv7 } from '@hasarbotu/database'
import { parsePlateNumber, plateSearchKey } from '@hasarbotu/domain'
import { folderManagementResponseSchema, type FolderManagementDecision } from '@hasarbotu/contracts'
import { createAuditService } from '../audit/service.js'
import { withTransaction } from '../db/executor.js'
import { latestCheck } from './folder-recovery-store.js'
import { enqueueVerifyJob } from '../agent/enqueue.js'
import { caseFolderIdentitySql } from '../storage/folder-identity.js'

// The append-only decision is authoritative, just like the existing inventory archive decision.
export const folderManagementJoin = `LEFT JOIN LATERAL (SELECT id,actor_user_id,details FROM audit_events
  WHERE organization_id=c.organization_id AND resource_id=c.id::text AND action='case.folder_management_changed'
  ORDER BY occurred_at DESC,id DESC LIMIT 1) m ON true`
export const pendingPlateCorrection = `(m.details->>'action'='correct_plate' AND m.details->>'scheduledCaseVersion'=c.version::text)`
export const plateCorrectionIssue = `(SELECT a.details->>'reason' FROM audit_events a
  WHERE a.organization_id=c.organization_id AND a.resource_id=c.id::text AND a.action='case.plate_correction_deferred'
    AND a.details->>'correctionRequestId'=m.id::text ORDER BY occurred_at DESC,id DESC LIMIT 1)`
export const activeFolderOperations = `(EXISTS(SELECT 1 FROM case_file_operations o WHERE o.organization_id=c.organization_id AND o.case_id=c.id
    AND o.status NOT IN ('ready','failed','stale','cancelled')) OR
  EXISTS(SELECT 1 FROM case_lifecycle_operations o WHERE o.organization_id=c.organization_id AND o.case_id=c.id
    AND o.status NOT IN ('blocked','closed','reopened','failed','stale','cancelled')) OR
  EXISTS(SELECT 1 FROM case_workspace_provisionings o WHERE o.organization_id=c.organization_id AND o.case_id=c.id
    AND o.status NOT IN ('ready','failed','stale','cancelled')) OR
  EXISTS(SELECT 1 FROM field_photo_uploads o WHERE o.organization_id=c.organization_id AND o.case_id=c.id
    AND o.status IN ('receiving','queued','processing')) OR
  EXISTS(SELECT 1 FROM jobs j WHERE j.organization_id=c.organization_id AND j.status IN ('pending','leased') AND (
    j.target_type='file_operation' AND j.target_id IN (SELECT id FROM case_file_operations WHERE organization_id=c.organization_id AND case_id=c.id)
    OR j.target_type='workspace_provisioning' AND j.target_id IN (SELECT id FROM case_workspace_provisionings WHERE organization_id=c.organization_id AND case_id=c.id))))`

export async function listFolderManagement(pool: pg.Pool, organizationId: string, search: string, includeRemoved: boolean, archiveAudit = false, after?: string) {
  const plate = parsePlateNumber(search)
  const normalized = plate.ok ? plateSearchKey(plate.value) : ''
  const rows = !normalized && !archiveAudit ? [] : (await pool.query(`SELECT c.id AS "caseId",c.plate,c.office_number AS "officeNumber",
    c.version,l.version AS "locationVersion",c.is_archived AS archived,c.lifecycle_status AS "lifecycleStatus",l.relative_path AS "relativePath",
    c.case_type AS "caseType",c.insurer_claim_number AS "insurerClaimNumber",c.loss_date::text AS "lossDate",
    l.storage_root_key AS "storageRootKey",r.source_folder_id AS "sourceFolderId",l.updated_at AS "locationUpdatedAt",
    m.details->>'disposition' disposition,CASE WHEN ${pendingPlateCorrection}
      THEN concat(m.details->>'explanation',' · Beklenen plaka: ',m.details->>'correctedPlate',
        CASE ${plateCorrectionIssue}
          WHEN 'folder_relocation_plate_target_missing' THEN ' · pCloud’da aynı klasörün adını doğru plakayla güncelleyin.'
          WHEN 'folder_relocation_cloud_identity_missing' THEN ' · Kayıtlı klasör kimliği pCloud’da bulunamadı. Mevcut klasörün yerini ve eşitlemesini kontrol edin.'
          WHEN 'folder_relocation_plate_mismatch' THEN ' · Bulunan klasörün adı doğru plakayla eşleşmiyor.'
          WHEN 'folder_relocation_plate_in_use' THEN ' · Doğru plaka başka bir ofis kaydında bulunuyor.'
          WHEN 'folder_relocation_location_in_use' THEN ' · Hedef klasör başka bir kayda bağlı veya ayrılmış.'
          WHEN 'source_previous_path_exists' THEN ' · Önceki klasör yolu hâlâ var. pCloud’daki klasörleri karşılaştırın.'
          WHEN 'folder_relocation_plate_correction_stale' THEN ' · Kayıt veya konum değişti. Dosya bilgilerini kontrol edip yeni istek oluşturun.'
          WHEN 'folder_relocation_operation_active' THEN ' · Devam eden dosya işleminin tamamlanması bekleniyor.'
        END)
      ELSE m.details->>'explanation' END explanation,
    ${archiveAudit ? `(${caseFolderIdentitySql})->>'kind' AS "registeredIdentity",` : ''}
    ${activeFolderOperations} AS "hasActiveOperations",
    (SELECT count(*)::int FROM documents d WHERE d.organization_id=c.organization_id AND d.case_id=c.id) AS "documentCount",
    (SELECT count(*)::int FROM case_notes n WHERE n.organization_id=c.organization_id AND n.case_id=c.id) AS "noteCount",
    CASE WHEN c.is_archived AND coalesce(i.details->>'managedArchive','false')<>'true'
        AND coalesce(m.details->>'disposition','')<>'recovery_requested' THEN 'manually_archived'
      WHEN c.is_archived OR l.id IS NULL OR l.verification_status<>'verified' OR ${caseFolderIdentitySql} IS NULL OR d.occurred_at>l.updated_at
        THEN 'needs_check' ELSE 'verified' END status
    FROM cases c LEFT JOIN case_locations l ON l.organization_id=c.organization_id AND l.case_id=c.id
    LEFT JOIN case_folder_registrations r ON r.organization_id=c.organization_id AND r.case_id=c.id
    ${folderManagementJoin}
    LEFT JOIN LATERAL (SELECT details FROM audit_events WHERE organization_id=c.organization_id AND resource_id=c.id::text
      AND action='case.office_inventory_reconciled' ORDER BY occurred_at DESC,id DESC LIMIT 1) i ON true
    LEFT JOIN LATERAL (SELECT occurred_at FROM audit_events WHERE organization_id=c.organization_id AND resource_id=c.id::text
      AND action='case.office_inventory_deferred' ORDER BY occurred_at DESC,id DESC LIMIT 1) d ON true
    WHERE c.organization_id=$1 AND (
      ($4 AND c.is_archived AND i.details->>'managedArchive'='true'
        AND i.details->>'reason'='outside_or_missing_office_folder'
        AND c.plate_normalized !~ '^(0[1-9]|[1-7][0-9]|8[01])[A-Z]{1,3}[0-9]{2,4}$'
        AND coalesce(m.details->>'disposition','')<>'removed' AND ($5::uuid IS NULL OR c.id>$5::uuid))
      OR (NOT $4 AND (strpos(c.plate_normalized,$2)>0
        OR (${pendingPlateCorrection} AND strpos(m.details->>'correctedPlateNormalized',$2)>0))
        AND ($3 OR coalesce(m.details->>'disposition','')<>'removed')))
    ORDER BY CASE WHEN NOT $4 THEN c.updated_at END DESC,c.id LIMIT 51`,
  [organizationId, normalized, includeRemoved, archiveAudit, after ?? null])).rows
  return folderManagementResponseSchema.parse(JSON.parse(JSON.stringify({
    items: rows.slice(0, 50), truncated: rows.length > 50,
    ...(archiveAudit ? { nextArchiveCursor: rows.length > 50 ? rows[49]!.caseId : null } : {}),
    latestCheck: await latestCheck(pool, organizationId),
  })))
}

type DecisionResult = 'ok' | 'not_found' | 'changed' | 'active' | 'invalid_state' | 'plate_owner'
export async function decideFolderManagement(pool: pg.Pool, actor: { organizationId: string; actorUserId: string; requestId: string },
  caseId: string, input: FolderManagementDecision): Promise<DecisionResult> {
  return withTransaction(pool, async db => {
    // Use the scanner's lock order so a concurrent scan cannot republish an operator removal.
    const root = (await db.query('SELECT storage_root_key FROM case_locations WHERE organization_id=$1 AND case_id=$2', [actor.organizationId, caseId])).rows[0]
    if (root) await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`folder-registration:${actor.organizationId}:${root.storage_root_key}`])
    const row = (await db.query(`SELECT c.version,c.is_archived,c.lifecycle_status,c.plate,c.plate_normalized,m.details->>'disposition' disposition
      FROM cases c ${folderManagementJoin} WHERE c.organization_id=$1 AND c.id=$2 FOR UPDATE OF c`, [actor.organizationId, caseId])).rows[0]
    if (!row) return 'not_found'
    if (row.version !== input.expectedVersion) return 'changed'
    if ((await db.query(`SELECT 1 FROM cases c WHERE c.organization_id=$1 AND c.id=$2 AND ${activeFolderOperations}`, [actor.organizationId, caseId])).rowCount) return 'active'
    if (input.action === 'remove' && row.disposition === 'removed'
      || input.action === 'recover' && !row.is_archived
      || input.action === 'dispute' && row.disposition === 'removed') return 'invalid_state'
    const location = (await db.query('SELECT * FROM case_locations WHERE organization_id=$1 AND case_id=$2 FOR UPDATE', [actor.organizationId, caseId])).rows[0]
    if ((location?.version ?? null) !== input.expectedLocationVersion) return 'changed'
    let correction: { previousPlate: string; correctedPlateNormalized: string; sourceFolderId: string; scheduledCaseVersion: number } | undefined
    if (input.action === 'correct_plate') {
      if (!location || !row.is_archived || row.lifecycle_status !== 'open' || row.disposition === 'removed') return 'invalid_state'
      const correctedPlate = parsePlateNumber(input.correctedPlate)
      if (!correctedPlate.ok) return 'invalid_state'
      const normalized = plateSearchKey(correctedPlate.value)
      if (normalized === row.plate_normalized) return 'invalid_state'
      const registration = (await db.query(`SELECT r.source_folder_id FROM case_folder_registrations r
        JOIN storage_roots s ON s.organization_id=r.organization_id AND s.root_key=r.storage_root_key AND s.is_active
        WHERE r.organization_id=$1 AND r.case_id=$2 AND r.storage_root_key=$3
          AND r.source_relative_path=$4`, [actor.organizationId, caseId, location.storage_root_key, location.relative_path])).rows[0]
      if (!registration) return 'invalid_state'
      if ((await db.query('SELECT 1 FROM cases WHERE organization_id=$1 AND id<>$2 AND plate_normalized=$3 LIMIT 1',
        [actor.organizationId, caseId, normalized])).rowCount) return 'plate_owner'
      correction = { previousPlate: row.plate, correctedPlateNormalized: normalized, sourceFolderId: registration.source_folder_id, scheduledCaseVersion: row.version + 1 }
    }
    if (input.action === 'dispute') {
      if (!location) return 'invalid_state'
      // A suspected wrong link must stop being usable for file writes until independently verified.
      await db.query("UPDATE case_locations SET verification_status='pending',version=version+1,updated_at=now() WHERE id=$1", [location.id])
      await db.query(`INSERT INTO case_location_history(id,organization_id,case_id,storage_root_key,relative_path,verification_status,source,changed_by_user_id,request_id)
        VALUES($1,$2,$3,$4,$5,'pending','system',$6,$7)`, [uuidv7(), actor.organizationId, caseId, location.storage_root_key, location.relative_path, actor.actorUserId, actor.requestId])
      await enqueueVerifyJob(db, { organizationId: actor.organizationId, type: 'verify_case_location', targetType: 'case_location',
        targetId: location.id, targetVersion: location.version + 1,
        payload: { storageRootKey: location.storage_root_key, relativePath: location.relative_path, kind: 'directory', declaredHash: null, declaredSize: null } })
    }
    await db.query(`UPDATE cases SET is_archived=CASE WHEN $3='remove' THEN true ELSE is_archived END,
      version=version+1,updated_at=now() WHERE organization_id=$1 AND id=$2`, [actor.organizationId, caseId, input.action])
    await createAuditService().record(db, { ...actor, action: 'case.folder_management_changed', entityType: 'case', entityId: caseId,
      details: { ...input, ...correction, disposition: input.action === 'remove' ? 'removed' : input.action === 'recover' || correction ? 'recovery_requested' : row.disposition ?? null,
        previousArchived: row.is_archived, previousDisposition: row.disposition ?? null, previousLocation: location ?? null,
        childRecordsPreserved: true, physicalFilesUnchanged: true } })
    return 'ok'
  })
}
