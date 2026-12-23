import type pg from 'pg'
import { uuidv7 } from '@hasarbotu/database'
import { parsePlateNumber, plateSearchKey } from '@hasarbotu/domain'
import { casePlateCorrectionStateSchema, folderManagementResponseSchema, type FolderManagementDecision } from '@hasarbotu/contracts'
import { createAuditService } from '../audit/service.js'
import { withTransaction } from '../db/executor.js'
import { latestCheck } from './folder-recovery-store.js'
import { enqueueVerifyJob } from '../agent/enqueue.js'
import { caseFolderIdentitySql } from '../storage/folder-identity.js'

// The append-only decision is authoritative, just like the existing inventory archive decision.
export const folderManagementJoin = `LEFT JOIN LATERAL (SELECT id,actor_user_id,details FROM audit_events
  WHERE organization_id=c.organization_id AND resource_id=c.id::text AND action='case.folder_management_changed'
  ORDER BY occurred_at DESC,id DESC LIMIT 1) m ON true`
export const pendingPlateCorrection = `(m.details->>'action'='correct_plate' AND coalesce(
  m.details->>'previousPlateNormalized'=c.plate_normalized,m.details->>'scheduledCaseVersion'=c.version::text))`
export const plateCorrectionIssue = `(SELECT a.details->>'reason' FROM audit_events a
  WHERE a.organization_id=c.organization_id AND a.resource_id=c.id::text AND a.action='case.plate_correction_deferred'
    AND a.details->>'correctionRequestId'=m.id::text ORDER BY occurred_at DESC,id DESC LIMIT 1)`
const plateCorrectionIssueMessage = `CASE ${plateCorrectionIssue}
  WHEN 'folder_relocation_plate_target_missing' THEN 'Klasör adı doğru plakayla eşleşmiyor.'
  WHEN 'folder_relocation_cloud_identity_missing' THEN 'Kayıtlı klasör kimliği pCloud’da bulunamadı. Klasörün yerini ve eşitlemesini kontrol edin.'
  WHEN 'folder_relocation_content_changed' THEN 'Klasör belgeleri kayıtla uyuşmuyor. Ofis Kontrol’de İçerikleri karşılaştır seçeneğini kullanın.'
  WHEN 'folder_relocation_content_identity_required' THEN 'Klasörü doğrulayacak belge veya kimlik bulunamadı. Klasör Bağlantıları bölümünde kontrol edin.'
  WHEN 'folder_workspace_identity_ambiguous' THEN 'Aynı klasör kimliği birden fazla konumda bulundu. Ofis Kontrol’de Diskte plaka ara seçeneğini kullanın.'
  WHEN 'folder_relocation_backup_failed' THEN 'Yedek doğrulanamadı. Sunucu diskini kontrol edip yeniden tarayın.'
  WHEN 'folder_relocation_plate_mismatch' THEN 'Bulunan klasörün adı doğru plakayla eşleşmiyor.'
  WHEN 'folder_relocation_plate_in_use' THEN 'Doğru plaka başka bir ofis kaydında bulunuyor.'
  WHEN 'folder_relocation_location_in_use' THEN 'Hedef klasör başka bir kayda bağlı veya ayrılmış.'
  WHEN 'folder_relocation_rename_conflict' THEN 'Yeni klasör adı kullanımda. Mevcut klasörleri karşılaştırın.'
  WHEN 'folder_relocation_rename_failed' THEN 'pCloud klasör adını değiştiremedi. Klasörün erişimini ve eşitlemesini kontrol edin.'
  WHEN 'source_previous_path_exists' THEN 'Önceki klasör yolu hâlâ var. pCloud’daki klasörleri karşılaştırın.'
  WHEN 'folder_relocation_plate_correction_stale' THEN 'Kayıt veya konum değişti. Dosya bilgilerini kontrol edip yeni istek oluşturun.'
  WHEN 'folder_relocation_operation_active' THEN 'Devam eden dosya işleminin tamamlanması bekleniyor.'
END`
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

// Both new notices and correction requests must check the target under the same transaction lock.
export async function lockPlateTarget(db: pg.PoolClient, organizationId: string, normalizedPlate: string) {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('plate-correction:' || $1 || ':' || $2,0))", [organizationId, normalizedPlate])
}

export async function hasPendingPlateCorrection(db: Pick<pg.Pool, 'query'>, organizationId: string, normalizedPlate: string) {
  return Boolean((await db.query(`SELECT 1 FROM cases c ${folderManagementJoin}
    WHERE c.organization_id=$1 AND m.details->>'correctedPlateNormalized'=$2 AND ${pendingPlateCorrection} LIMIT 1`,
  [organizationId, normalizedPlate])).rowCount)
}

// The creator is immutable and is also recorded for cases opened through SBM/Eksist.
const caseCreator = `EXISTS (SELECT 1 FROM audit_events a WHERE a.organization_id=c.organization_id
  AND a.resource_type='case' AND a.resource_id=c.id::text AND a.action='case.created' AND a.actor_user_id=$3)`
const noFolder = `(l.id IS NULL
  AND NOT EXISTS (SELECT 1 FROM case_workspace_provisionings w WHERE w.organization_id=c.organization_id AND w.case_id=c.id)
  AND NOT EXISTS (SELECT 1 FROM case_folder_registrations f WHERE f.organization_id=c.organization_id AND f.case_id=c.id))`

export async function getCasePlateCorrection(pool: pg.Pool, organizationId: string, caseId: string, creatorId: string | null) {
  const { rows } = await pool.query(`SELECT c.plate,c.version,l.version AS "locationVersion",
    CASE WHEN ${pendingPlateCorrection} THEN m.details->>'correctedPlate' END AS "pendingPlate",
    CASE WHEN ${pendingPlateCorrection} THEN ${plateCorrectionIssueMessage} END AS issue,
    CASE WHEN ${pendingPlateCorrection} THEN 'pending' WHEN ${activeFolderOperations} THEN 'busy'
      WHEN ${noFolder} OR (r.id IS NOT NULL AND s.root_key IS NOT NULL) THEN 'ready' ELSE 'waiting_for_folder' END AS availability
    FROM cases c ${folderManagementJoin}
    LEFT JOIN case_locations l ON l.organization_id=c.organization_id AND l.case_id=c.id
    LEFT JOIN case_folder_registrations r ON r.organization_id=c.organization_id AND r.case_id=c.id
      AND r.storage_root_key=l.storage_root_key AND r.source_relative_path=l.relative_path
    LEFT JOIN storage_roots s ON s.organization_id=c.organization_id AND s.root_key=l.storage_root_key AND s.is_active
    WHERE c.organization_id=$1 AND c.id=$2 AND NOT c.is_archived AND coalesce(m.details->>'disposition','')<>'removed'
      AND ($3::uuid IS NULL OR ${caseCreator})`, [organizationId, caseId, creatorId])
  return casePlateCorrectionStateSchema.parse({ correction: rows[0] ?? null })
}

export async function listFolderManagement(pool: pg.Pool, organizationId: string, search: string, includeRemoved: boolean, archiveAudit = false, after?: string, plateCorrectionDetails = false) {
  const plate = parsePlateNumber(search)
  const normalized = plate.ok ? plateSearchKey(plate.value) : ''
  const office = /^\d{4}\/\d+$/.test(search) ? search : null
  const rows = !normalized && !office && !archiveAudit ? [] : (await pool.query(`SELECT c.id AS "caseId",c.plate,c.office_number AS "officeNumber",
    c.version,l.version AS "locationVersion",c.is_archived AS archived,c.lifecycle_status AS "lifecycleStatus",l.relative_path AS "relativePath",
    c.case_type AS "caseType",c.insurer_claim_number AS "insurerClaimNumber",c.loss_date::text AS "lossDate",
    l.storage_root_key AS "storageRootKey",r.source_folder_id AS "sourceFolderId",l.updated_at AS "locationUpdatedAt",
    ${plateCorrectionDetails ? `CASE WHEN ${pendingPlateCorrection} THEN m.details->>'correctedPlate' END AS "pendingCorrectedPlate",` : ''}
    m.details->>'disposition' disposition,CASE WHEN ${pendingPlateCorrection}
      THEN concat_ws(' · ',m.details->>'explanation',concat('Beklenen plaka: ',m.details->>'correctedPlate'),${plateCorrectionIssueMessage})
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
      OR (NOT $4 AND (c.office_number=$6 OR ($6::text IS NULL AND (strpos(c.plate_normalized,$2)>0
        OR (${pendingPlateCorrection} AND strpos(m.details->>'correctedPlateNormalized',$2)>0))))
        AND ($3 OR coalesce(m.details->>'disposition','')<>'removed')))
    ORDER BY CASE WHEN NOT $4 THEN c.updated_at END DESC,c.id LIMIT 51`,
  [organizationId, normalized, includeRemoved, archiveAudit, after ?? null, office])).rows
  return folderManagementResponseSchema.parse(JSON.parse(JSON.stringify({
    items: rows.slice(0, 50), truncated: rows.length > 50,
    ...(archiveAudit ? { nextArchiveCursor: rows.length > 50 ? rows[49]!.caseId : null } : {}),
    latestCheck: await latestCheck(pool, organizationId),
  })))
}

type DecisionResult = 'ok' | 'not_found' | 'changed' | 'active' | 'invalid_state' | 'plate_owner'
export async function decideFolderManagement(pool: pg.Pool, actor: { organizationId: string; actorUserId: string; requestId: string },
  caseId: string, input: FolderManagementDecision, caseAccess?: { creatorOnly: boolean }): Promise<DecisionResult> {
  return withTransaction(pool, async db => {
    // Use the scanner's lock order so a concurrent scan cannot republish an operator removal.
    const root = (await db.query('SELECT storage_root_key FROM case_locations WHERE organization_id=$1 AND case_id=$2', [actor.organizationId, caseId])).rows[0]
    if (root) await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`folder-registration:${actor.organizationId}:${root.storage_root_key}`])
    const row = (await db.query(`SELECT c.version,c.is_archived,c.plate,c.plate_normalized,m.details->>'disposition' disposition,
      m.details->>'previousDisposition' previous_disposition,
      ${pendingPlateCorrection} AS correction_pending
      FROM cases c ${folderManagementJoin} WHERE c.organization_id=$1 AND c.id=$2
      ${caseAccess ? `AND NOT c.is_archived AND ($3::uuid IS NULL OR ${caseCreator})` : ''} FOR UPDATE OF c`,
    caseAccess ? [actor.organizationId, caseId, caseAccess.creatorOnly ? actor.actorUserId : null] : [actor.organizationId, caseId])).rows[0]
    if (!row) return 'not_found'
    if (caseAccess && input.action !== 'correct_plate' && (input.action !== 'dispute' || !row.correction_pending)) return 'invalid_state'
    if (row.version !== input.expectedVersion) return 'changed'
    if (row.correction_pending && input.action !== 'dispute') return 'active'
    if ((await db.query(`SELECT 1 FROM cases c WHERE c.organization_id=$1 AND c.id=$2 AND ${activeFolderOperations}`, [actor.organizationId, caseId])).rowCount) return 'active'
    if (input.action === 'remove' && row.disposition === 'removed'
      || input.action === 'recover' && !row.is_archived
      || input.action === 'dispute' && row.disposition === 'removed') return 'invalid_state'
    const location = (await db.query('SELECT * FROM case_locations WHERE organization_id=$1 AND case_id=$2 FOR UPDATE', [actor.organizationId, caseId])).rows[0]
    if ((location?.version ?? null) !== input.expectedLocationVersion) return 'changed'
    let correction: { previousPlate: string; previousPlateNormalized: string; correctedPlateNormalized: string; sourceFolderId: string; scheduledCaseVersion: number; expectedLocationVersion: number } | undefined
    if (input.action === 'correct_plate') {
      if (row.disposition === 'removed') return 'invalid_state'
      const correctedPlate = parsePlateNumber(input.correctedPlate)
      if (!correctedPlate.ok) return 'invalid_state'
      const normalized = plateSearchKey(correctedPlate.value)
      if (normalized === row.plate_normalized) return 'invalid_state'
      await lockPlateTarget(db, actor.organizationId, normalized)
      if ((await db.query('SELECT 1 FROM cases WHERE organization_id=$1 AND id<>$2 AND plate_normalized=$3 LIMIT 1',
        [actor.organizationId, caseId, normalized])).rowCount || await hasPendingPlateCorrection(db, actor.organizationId, normalized)) return 'plate_owner'
      if (!location) {
        if (!caseAccess || !(await db.query(`SELECT 1 FROM cases c LEFT JOIN case_locations l ON l.organization_id=c.organization_id AND l.case_id=c.id
          WHERE c.organization_id=$1 AND c.id=$2 AND ${noFolder}`, [actor.organizationId, caseId])).rowCount) return 'invalid_state'
        await db.query(`UPDATE cases SET plate=$3,plate_normalized=$4,version=version+1,updated_at=now()
          WHERE organization_id=$1 AND id=$2`, [actor.organizationId, caseId, correctedPlate.value, normalized])
        await createAuditService().record(db, { ...actor, action: 'case.plate_corrected', entityType: 'case', entityId: caseId,
          details: { previousPlate: row.plate, plate: correctedPlate.value, explanation: input.explanation, fromVersion: row.version, toVersion: row.version + 1 } })
        return 'ok'
      }
      const registration = (await db.query(`SELECT r.source_folder_id FROM case_folder_registrations r
        JOIN storage_roots s ON s.organization_id=r.organization_id AND s.root_key=r.storage_root_key AND s.is_active
        WHERE r.organization_id=$1 AND r.case_id=$2 AND r.storage_root_key=$3
          AND r.source_relative_path=$4`, [actor.organizationId, caseId, location.storage_root_key, location.relative_path])).rows[0]
      if (!registration) return 'invalid_state'
      correction = { previousPlate: row.plate, previousPlateNormalized: row.plate_normalized, correctedPlateNormalized: normalized,
        sourceFolderId: registration.source_folder_id, scheduledCaseVersion: row.version + 1,
        expectedLocationVersion: location.version + Number(input.renameFolder === true) }
    }
    if (input.action === 'dispute' || correction && correction.expectedLocationVersion !== location.version) {
      if (!location) return 'invalid_state'
      // A suspected wrong link must stop being usable for file writes until independently verified.
      await db.query("UPDATE case_locations SET verification_status='pending',version=version+1,updated_at=now() WHERE id=$1", [location.id])
      await db.query(`INSERT INTO case_location_history(id,organization_id,case_id,storage_root_key,relative_path,verification_status,source,changed_by_user_id,request_id)
        VALUES($1,$2,$3,$4,$5,'pending','system',$6,$7)`, [uuidv7(), actor.organizationId, caseId, location.storage_root_key, location.relative_path, actor.actorUserId, actor.requestId])
      if (input.action === 'dispute') await enqueueVerifyJob(db, { organizationId: actor.organizationId, type: 'verify_case_location', targetType: 'case_location',
        targetId: location.id, targetVersion: location.version + 1,
        payload: { storageRootKey: location.storage_root_key, relativePath: location.relative_path, kind: 'directory', declaredHash: null, declaredSize: null } })
    }
    await db.query(`UPDATE cases SET is_archived=CASE WHEN $3='remove' THEN true ELSE is_archived END,
      version=version+1,updated_at=now() WHERE organization_id=$1 AND id=$2`, [actor.organizationId, caseId, input.action])
    await createAuditService().record(db, { ...actor, action: 'case.folder_management_changed', entityType: 'case', entityId: caseId,
      details: { ...input, ...correction, disposition: input.action === 'remove' ? 'removed' : input.action === 'recover' || correction ? 'recovery_requested'
        : (row.correction_pending ? row.previous_disposition : row.disposition) ?? null,
        previousArchived: row.is_archived, previousDisposition: row.disposition ?? null, previousLocation: location ?? null,
        childRecordsPreserved: true, physicalFilesUnchanged: true } })
    return 'ok'
  })
}

/** Hold the scanner and case locks while changing the filesystem name for an approved request. */
export async function renameRequestedPlateFolder(pool: pg.Pool, organizationId: string, rootKey: string,
  requestId: string, sourceFolderId: string, relativePath: string, targetPath: string, renameFolder: () => Promise<void>) {
  await withTransaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`folder-registration:${organizationId}:${rootKey}`])
    const row = (await db.query(`SELECT c.id,m.details,
      l.version AS location_version,${activeFolderOperations} AS operation_active
      FROM cases c ${folderManagementJoin}
      JOIN case_locations l ON l.organization_id=c.organization_id AND l.case_id=c.id
      JOIN case_folder_registrations r ON r.organization_id=c.organization_id AND r.case_id=c.id AND r.storage_root_key=l.storage_root_key
      JOIN storage_roots s ON s.organization_id=c.organization_id AND s.root_key=l.storage_root_key AND s.is_active
      WHERE c.organization_id=$1 AND l.storage_root_key=$2 AND r.source_folder_id=$3 AND l.relative_path=$4
        AND r.source_relative_path=l.relative_path AND m.id=$5 AND ${pendingPlateCorrection}
        AND m.details->>'renameFolder'='true' FOR UPDATE OF c,l`, [organizationId, rootKey, sourceFolderId, relativePath, requestId])).rows[0]
    if (!row || row.details.expectedLocationVersion !== row.location_version) throw new Error('folder_relocation_plate_correction_stale')
    if (row.operation_active) throw new Error('folder_relocation_operation_active')
    if ((await db.query('SELECT 1 FROM cases WHERE organization_id=$1 AND id<>$2 AND plate_normalized=$3 LIMIT 1',
      [organizationId, row.id, row.details.correctedPlateNormalized])).rowCount) throw new Error('folder_relocation_plate_in_use')
    await db.query(`SELECT pg_advisory_xact_lock(hashtextextended('folder-path:' || $1 || ':' || $2 || ':' || hb_folder_path_key($3),0))`,
      [organizationId, rootKey, targetPath])
    if (await folderPathOwnedByAnotherCase(db, organizationId, rootKey, targetPath, row.id)) throw new Error('folder_relocation_location_in_use')
    await renameFolder()
  })
}

export async function folderPathOwnedByAnotherCase(db: pg.Pool | pg.PoolClient, organizationId: string,
  rootKey: string, path: string, caseId: string) {
  return Boolean((await db.query(`SELECT 1 FROM case_locations WHERE organization_id=$1 AND storage_root_key=$2 AND hb_folder_path_key(relative_path)=hb_folder_path_key($3) AND case_id<>$4
    UNION ALL SELECT 1 FROM case_workspace_provisionings WHERE organization_id=$1 AND storage_root_key=$2 AND hb_folder_path_key(relative_path)=hb_folder_path_key($3) AND case_id<>$4
    UNION ALL SELECT 1 FROM case_file_operations WHERE organization_id=$1 AND destination_storage_root_key=$2 AND hb_folder_path_key(destination_relative_path)=hb_folder_path_key($3)
      AND case_id<>$4 AND status NOT IN ('ready','stale','cancelled') LIMIT 1`, [organizationId, rootKey, path, caseId])).rowCount)
}
