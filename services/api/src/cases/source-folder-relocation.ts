import { createHash } from 'node:crypto'
import type pg from 'pg'
import { z } from 'zod'
import { idSchema, relativePathSchema, storageRootKeySchema } from '@hasarbotu/contracts'
import { parseSourcePlateFolderName, plateSearchKey } from '@hasarbotu/domain'
import { uuidv7 } from '@hasarbotu/database'
import { createAuditService } from '../audit/service.js'
import { enqueueVerifyJob } from '../agent/enqueue.js'
import { resolveFileLocations } from '../storage/file-location.js'
import { activeFolderOperations, folderManagementJoin, folderPathOwnedByAnotherCase, pendingPlateCorrection } from './folder-management-store.js'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const sourceFolderRelocationSchema = z.strictObject({
  storageRootKey: storageRootKeySchema,
  decision: z.string().trim().min(1).max(1000),
  bindings: z.array(z.strictObject({
    caseId: idSchema,
    sourceFolderId: z.string().regex(/^[0-9]+$/),
    relativePath: relativePathSchema,
    expectedCaseVersion: z.number().int().positive(),
    expectedLifecycleStatus: z.enum(['open', 'closed']),
    physicallyClosed: z.boolean(),
    plateCorrectionRequestId: idSchema.optional(),
    previousLocation: z.strictObject({ id: idSchema, storageRootKey: storageRootKeySchema, relativePath: relativePathSchema, version: z.number().int().positive() }),
    identity: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('registered') }),
      z.strictObject({ kind: z.literal('workspace'), workspaceId: idSchema,
        previousSourceFolderId: z.string().regex(/^\d+$/).nullable(), manifestHash: digest }),
      // Maintenance-only reviewed recovery for cloud copy/delete moves that recreate IDs.
      // Automatic discovery never manufactures an operator decision from a plate match.
      z.strictObject({ kind: z.literal('reviewed_recreation'), reviewedByUserId: idSchema,
        previousSourceFolderId: z.string().regex(/^\d+$/).nullable(), evidenceSha256: digest,
        files: z.array(z.strictObject({ recordedPath: relativePathSchema, relativePath: relativePathSchema, sha256: digest })).min(2).max(1000),
        candidates: z.array(z.strictObject({ caseId: idSchema, version: z.number().int().positive() })).min(1).max(100),
      }),
      z.strictObject({ kind: z.literal('v1'), stableSourceIdentity: digest, sourceFileHash: digest }),
      z.strictObject({ kind: z.literal('tracked_files'), manifestHash: digest,
        continuity: z.array(z.strictObject({ relativePath: relativePathSchema, sha256: digest,
          fileId: z.string().regex(/^\d+$/), pcloudHash: z.string().regex(/^-?\d+$/), attestationHash: digest })).length(2).optional(),
      }),
    ]),
  })).min(1).max(10_000),
})
export type SourceFolderRelocation = z.infer<typeof sourceFolderRelocationSchema>
interface Queryable { query: pg.Pool['query'] }
interface Actor { organizationId: string; actorUserId: string; requestId: string }
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const fail = (code: string): never => { throw new Error(code) }

/** Legacy workspaces predate UUID markers. Require their complete, distinct recorded contents. */
export async function readTrackedFolderIdentity(db: Queryable, organizationId: string, caseId: string, storageRootKey: string, previousPath: string) {
  const rows = (await db.query(`SELECT relative_path,current_hash FROM tracked_files
    WHERE organization_id=$1 AND case_id=$2 AND storage_root_key=$3 ORDER BY relative_path FOR SHARE`, [organizationId, caseId, storageRootKey])).rows
  const prefix = previousPath + '/'
  if (rows.length < 2 || new Set(rows.map(r => r.current_hash)).size < 2
    || rows.some(r => !r.relative_path.startsWith(prefix) || !digest.safeParse(r.current_hash).success)) fail('folder_relocation_content_identity_required')
  const files = rows.map(row => ({ relativePath: relativePathSchema.parse(row.relative_path.slice(prefix.length)), sha256: row.current_hash as string }))
  return { files, manifestHash: hash(files) }
}

/** UUID-marked workspaces also prove ownership; verify every recorded file, including after earlier moves. */
export async function readWorkspaceFolderIdentity(db: pg.Pool | pg.PoolClient, organizationId: string, caseId: string, storageRootKey: string, previousPath: string, firstBinding = false, correctionId?: string, destinationPath?: string) {
  // A new cloud ID at the exact, verified rename destination must still prove every
  // live file. Only absences recorded before that operation may be historical.
  const recorded = (await db.query<{ case_id: string; storage_root_key: string; relative_path: string; current_hash: string; created_at: Date }>(`WITH cutoff AS (
      SELECT occurred_at FROM audit_events WHERE organization_id=$1 AND resource_id=$2::uuid::text
        AND id=$3 AND action='case.folder_management_changed'
      UNION ALL
      SELECT lo.created_at FROM cases c JOIN case_locations l ON l.organization_id=c.organization_id AND l.case_id=c.id
      JOIN case_lifecycle_operations lo ON lo.organization_id=c.organization_id AND lo.case_id=c.id
      JOIN case_file_operations fo ON fo.organization_id=c.organization_id AND fo.case_id=c.id AND fo.id=lo.linked_file_operation_id
      JOIN jobs j ON j.organization_id=c.organization_id AND j.id=fo.active_job_id AND j.target_id=fo.id AND j.target_type='file_operation'
      WHERE $6 AND c.organization_id=$1 AND c.id=$2::uuid AND NOT c.is_archived AND lo.approved_at IS NOT NULL
        AND lo.status IN ('closed','reopened') AND lo.target_lifecycle_status=c.lifecycle_status AND lo.expected_case_version+1=c.version
        AND l.verification_status='verified' AND l.storage_root_key=$4 AND l.relative_path=$5
        AND fo.status='ready' AND fo.strategy='atomic_rename' AND fo.finalized_at IS NOT NULL AND fo.manifest_hash IS NOT NULL
        AND fo.expected_location_id=l.id AND fo.expected_location_version+1=l.version AND fo.source_storage_root_key=$4
        AND fo.destination_storage_root_key=$4 AND fo.destination_relative_path=l.relative_path AND j.status='succeeded'
    ) SELECT f.case_id,f.storage_root_key,f.relative_path,f.current_hash,o.observed_at AS created_at
    FROM tracked_files f LEFT JOIN document_observations o ON o.file_id=f.id AND o.revision=f.revision
    WHERE f.organization_id=$1 AND f.case_id=$2::uuid
      AND (f.available OR NOT EXISTS (
        SELECT 1 FROM audit_events missing CROSS JOIN cutoff request
        WHERE missing.organization_id=f.organization_id AND missing.resource_id=f.case_id::text
          AND missing.action='tracking.document_missing'
          AND missing.occurred_at BETWEEN o.observed_at AND request.occurred_at
          AND missing.details->>'fileName'=regexp_replace(f.relative_path,'^.*/','')
      )) ORDER BY f.relative_path FOR SHARE OF f`, [organizationId, caseId, correctionId ?? null, storageRootKey, previousPath,
        !firstBinding && !correctionId && destinationPath === previousPath])).rows
  if (recorded.some(row => !(row.created_at instanceof Date))) fail('folder_relocation_content_identity_required')
  const rows = await resolveFileLocations(db, organizationId, recorded)
  const prefix = previousPath + '/'
  if ((!firstBinding && !rows.length) || rows.some(row => row.storage_root_key !== storageRootKey || !row.relative_path.startsWith(prefix)
    || !digest.safeParse(row.current_hash).success)) fail('folder_relocation_content_identity_required')
  const files = rows.map(row => ({ relativePath: relativePathSchema.parse(row.relative_path.slice(prefix.length)), sha256: row.current_hash as string }))
    .sort((a, b) => a.relativePath.localeCompare(b.relativePath))
  return { files, manifestHash: hash(files) }
}

/** A source move follows proven identity. Only an operator decision can change a plate. */
export async function planSourceFolderRelocation(db: pg.Pool | pg.PoolClient, organizationId: string, input: SourceFolderRelocation) {
  idSchema.parse(organizationId)
  const parsed = sourceFolderRelocationSchema.parse(input)
  const manifest = { ...parsed, bindings: [...parsed.bindings].sort((a, b) => a.caseId.localeCompare(b.caseId)) }
  for (const field of ['caseId', 'sourceFolderId', 'relativePath'] as const) {
    if (new Set(manifest.bindings.map(b => b[field].toLowerCase())).size !== manifest.bindings.length) fail('folder_relocation_duplicate')
  }
  if (!(await db.query('SELECT 1 FROM storage_roots WHERE organization_id=$1 AND root_key=$2 AND is_active', [organizationId, manifest.storageRootKey])).rowCount) fail('folder_active_root_required')
  for (const binding of manifest.bindings) {
    const row = (await db.query(`SELECT c.plate_normalized,c.lifecycle_status,c.version,c.is_archived,
      m.id AS management_id,m.details AS management,${pendingPlateCorrection} AS correction_pending
      FROM cases c ${folderManagementJoin} WHERE c.organization_id=$1 AND c.id=$2 FOR SHARE OF c`, [organizationId, binding.caseId])).rows[0]
    if (!row) fail('folder_relocation_case_not_found')
    if (row.is_archived) {
      // The office inventory can restore its own archives after the same source ID reappears at a new path.
      const previous = (await db.query(`SELECT details FROM audit_events WHERE organization_id=$1 AND resource_id=$2
        AND action='case.office_inventory_reconciled' ORDER BY occurred_at DESC,id DESC LIMIT 1`, [organizationId, binding.caseId])).rows[0]
      const management = row.management?.disposition
      if (binding.identity.kind === 'v1' || management === 'removed'
        || previous?.details?.managedArchive !== true && management !== 'recovery_requested') fail('folder_relocation_case_not_found')
    }
    const plate = parseSourcePlateFolderName(binding.relativePath.split('/').at(-1)!)?.plate
    if (binding.plateCorrectionRequestId) {
      const request = row.management
      const previousSourceFolderId = binding.identity.kind === 'registered' ? binding.sourceFolderId
        : binding.identity.kind === 'workspace' || binding.identity.kind === 'reviewed_recreation' ? binding.identity.previousSourceFolderId : null
      if (!row.correction_pending || row.management_id !== binding.plateCorrectionRequestId
        || request.sourceFolderId !== previousSourceFolderId || request.expectedLocationVersion !== binding.previousLocation.version
        || request.correctedPlateNormalized === row.plate_normalized) fail('folder_relocation_plate_correction_stale')
      if (!plate || plateSearchKey(plate) !== request.correctedPlateNormalized) fail('folder_relocation_plate_mismatch')
      if ((await db.query('SELECT 1 FROM cases WHERE organization_id=$1 AND id<>$2 AND plate_normalized=$3 LIMIT 1',
        [organizationId, binding.caseId, request.correctedPlateNormalized])).rowCount) fail('folder_relocation_plate_in_use')
      if ((await db.query(`SELECT 1 FROM cases c WHERE c.organization_id=$1 AND c.id=$2 AND ${activeFolderOperations}`,
        [organizationId, binding.caseId])).rowCount) fail('folder_relocation_operation_active')
    } else if (row.correction_pending || !plate || plateSearchKey(plate) !== row.plate_normalized) fail('folder_relocation_plate_mismatch')
    if (row.version !== binding.expectedCaseVersion || row.lifecycle_status !== binding.expectedLifecycleStatus) fail('folder_relocation_case_changed')
    const closed = binding.relativePath.split('/').slice(0, -1).some(p => p.toLocaleUpperCase('tr').startsWith('KAPALI'))
    if (closed !== binding.physicallyClosed) fail('folder_relocation_placement_mismatch')
    const current = (await db.query('SELECT id,storage_root_key,relative_path,version FROM case_locations WHERE organization_id=$1 AND case_id=$2 FOR SHARE', [organizationId, binding.caseId])).rows[0]
    const previous = binding.previousLocation
    if (!current || current.id !== previous.id || current.storage_root_key !== previous.storageRootKey || current.relative_path !== previous.relativePath || current.version !== previous.version) fail('folder_relocation_location_changed')
    if (previous.storageRootKey !== manifest.storageRootKey
      || previous.relativePath.toLowerCase() === binding.relativePath.toLowerCase()
        && (!['reviewed_recreation', 'workspace'].includes(binding.identity.kind)
          || !('previousSourceFolderId' in binding.identity) || binding.identity.previousSourceFolderId === binding.sourceFolderId)) fail('folder_relocation_move_required')
    if (await folderPathOwnedByAnotherCase(db, organizationId, manifest.storageRootKey, binding.relativePath, binding.caseId)) fail('folder_relocation_location_in_use')
    const registrations = (await db.query('SELECT case_id,storage_root_key,source_folder_id FROM case_folder_registrations WHERE organization_id=$1 AND (case_id=$2 OR (storage_root_key=$3 AND source_folder_id=$4)) FOR SHARE', [organizationId, binding.caseId, manifest.storageRootKey, binding.sourceFolderId])).rows
    if (binding.identity.kind === 'registered') {
      if (registrations.length !== 1 || registrations[0].case_id !== binding.caseId || registrations[0].storage_root_key !== manifest.storageRootKey || registrations[0].source_folder_id !== binding.sourceFolderId) fail('folder_relocation_registered_identity_required')
    } else if (binding.identity.kind === 'workspace') {
      const identity = binding.identity
      const firstBinding = identity.previousSourceFolderId === null
      if (firstBinding ? registrations.length !== 0 : registrations.length !== 1 || registrations[0].case_id !== binding.caseId
        || registrations[0].storage_root_key !== manifest.storageRootKey
        || registrations[0].source_folder_id !== identity.previousSourceFolderId) fail('folder_relocation_registered_identity_required')
      // A ready marker may move before the first cloud observation. Never infer a first binding from a plate.
      if (firstBinding && (row.is_archived || row.management?.disposition === 'removed'
        || binding.relativePath === previous.relativePath)) fail('folder_relocation_workspace_identity_required')
      if (!(await db.query(`SELECT 1 FROM case_workspace_provisionings WHERE organization_id=$1 AND case_id=$2
        AND id=$3 AND storage_root_key=$4 AND status='ready' AND ($5::text IS NULL OR relative_path=$5) FOR SHARE`,
      [organizationId, binding.caseId, identity.workspaceId, manifest.storageRootKey, firstBinding ? previous.relativePath : null])).rowCount) fail('folder_relocation_workspace_identity_required')
      const content = await readWorkspaceFolderIdentity(db, organizationId, binding.caseId, manifest.storageRootKey, previous.relativePath, firstBinding, binding.plateCorrectionRequestId, binding.relativePath)
      if (content.manifestHash !== identity.manifestHash) fail('folder_relocation_content_changed')
      if ((await db.query(`SELECT 1 FROM case_file_operations WHERE organization_id=$1 AND case_id=$2 AND status NOT IN ('ready','failed','stale','cancelled')
        UNION ALL SELECT 1 FROM case_lifecycle_operations WHERE organization_id=$1 AND case_id=$2 AND status NOT IN ('blocked','closed','reopened','failed','stale','cancelled')
        UNION ALL SELECT 1 FROM field_photo_uploads WHERE organization_id=$1 AND case_id=$2 AND status IN ('receiving','queued','processing')`, [organizationId, binding.caseId])).rowCount) fail('folder_relocation_operation_active')
    } else if (binding.identity.kind === 'reviewed_recreation') {
      const identity = binding.identity
      const own = registrations.find(r => r.case_id === binding.caseId)
      if ((own?.source_folder_id ?? null) !== identity.previousSourceFolderId
        || registrations.some(r => r.case_id !== binding.caseId)
        || (own && own.storage_root_key !== manifest.storageRootKey)) fail('folder_relocation_registered_identity_required')
      const candidates = (await db.query('SELECT id AS "caseId",version FROM cases WHERE organization_id=$1 AND plate_normalized=$2 ORDER BY id', [organizationId, row.plate_normalized])).rows
      if (JSON.stringify(candidates) !== JSON.stringify([...identity.candidates].sort((a, b) => a.caseId.localeCompare(b.caseId)))) fail('folder_relocation_candidates_changed')
      const tracked = (await db.query('SELECT relative_path,current_hash FROM tracked_files WHERE organization_id=$1 AND case_id=$2 AND storage_root_key=$3 FOR SHARE', [organizationId, binding.caseId, manifest.storageRootKey])).rows
      const paths = [previous.relativePath, ...(await db.query(`SELECT relative_path FROM case_location_history WHERE organization_id=$1 AND case_id=$2 AND storage_root_key=$3
        UNION SELECT previous_relative_path FROM case_location_history WHERE organization_id=$1 AND case_id=$2 AND previous_storage_root_key=$3 AND previous_relative_path IS NOT NULL`, [organizationId, binding.caseId, manifest.storageRootKey])).rows.map(r => r.relative_path)]
      if (new Set(identity.files.map(f => f.sha256)).size < 2 || new Set(identity.files.map(f => f.relativePath.toUpperCase())).size !== identity.files.length
        || identity.files.some(f => !paths.some(path => f.recordedPath === path + '/' + f.relativePath)
          || !tracked.some(t => t.relative_path === f.recordedPath && t.current_hash === f.sha256))) fail('folder_relocation_content_identity_required')
      if ((await db.query(`SELECT 1 FROM case_file_operations WHERE organization_id=$1 AND case_id=$2 AND status NOT IN ('ready','failed','stale','cancelled')
        UNION ALL SELECT 1 FROM case_lifecycle_operations WHERE organization_id=$1 AND case_id=$2 AND status NOT IN ('blocked','closed','reopened','failed','stale','cancelled')
        UNION ALL SELECT 1 FROM field_photo_uploads WHERE organization_id=$1 AND case_id=$2 AND status IN ('receiving','queued','processing')`, [organizationId, binding.caseId])).rowCount) fail('folder_relocation_operation_active')
    } else if (binding.identity.kind === 'v1') {
      if (registrations.length) fail('folder_relocation_already_registered')
      const origin = await db.query(`SELECT 1 FROM v1_import_records r
        LEFT JOIN v1_import_record_reconciliations x ON x.legacy_import_record_id=r.id AND x.organization_id=r.organization_id
        WHERE r.organization_id=$1 AND r.case_id=$2 AND r.item_type='case' AND r.target_type='case' AND r.target_id=$2
          AND r.status IN ('created','backfilled','skipped_existing') AND coalesce(r.stable_source_identity,x.stable_source_identity)=$3`, [organizationId, binding.caseId, binding.identity.stableSourceIdentity])
      if (!origin.rowCount) fail('folder_relocation_v1_identity_required')
    } else {
      if (registrations.length) fail('folder_relocation_already_registered')
      // A same-plate duplicate still needs a separate operator decision, even with matching documents.
      if ((await db.query('SELECT id FROM cases WHERE organization_id=$1 AND plate_normalized=$2', [organizationId, row.plate_normalized])).rowCount !== 1) fail('folder_relocation_content_identity_required')
      if (!(await db.query(`SELECT 1 FROM case_workspace_provisionings WHERE organization_id=$1 AND case_id=$2
        AND storage_root_key=$3 AND relative_path=$4 AND status='ready'`, [organizationId, binding.caseId, manifest.storageRootKey, previous.relativePath])).rowCount) fail('folder_relocation_content_identity_required')
      const content = await readTrackedFolderIdentity(db, organizationId, binding.caseId, manifest.storageRootKey, previous.relativePath)
      if (content.manifestHash !== binding.identity.manifestHash) fail('folder_relocation_content_changed')
      const continuity = binding.identity.continuity
      if (continuity && (new Set(continuity.map(f => f.fileId)).size !== 2 || new Set(continuity.map(f => f.sha256)).size !== 2
        || continuity.some(f => !content.files.some(recorded => recorded.relativePath === f.relativePath && recorded.sha256 === f.sha256)))) fail('folder_relocation_content_identity_required')
      if ((await db.query(`SELECT 1 FROM case_file_operations WHERE organization_id=$1 AND case_id=$2 AND status NOT IN ('ready','failed','stale','cancelled')
        UNION ALL SELECT 1 FROM case_lifecycle_operations WHERE organization_id=$1 AND case_id=$2 AND status NOT IN ('blocked','closed','reopened','failed','stale','cancelled')
        UNION ALL SELECT 1 FROM field_photo_uploads WHERE organization_id=$1 AND case_id=$2 AND status IN ('receiving','queued','processing')`, [organizationId, binding.caseId])).rowCount) fail('folder_relocation_operation_active')
    }
  }
  const payload = { organizationId, manifest }
  return { ...payload, planHash: hash(payload) }
}

/** The verifier attests the live cloud ID, absent old path, and every hash required by the identity. */
export async function applySourceFolderRelocation(pool: pg.Pool, actor: Actor,
  plan: Awaited<ReturnType<typeof planSourceFolderRelocation>>, approvedHash: string,
  verifySource: (binding: SourceFolderRelocation['bindings'][number], storageRootKey: string) => Promise<void>) {
  const { planHash, ...payload } = plan
  if (actor.organizationId !== plan.organizationId || approvedHash !== planHash || hash(payload) !== approvedHash) fail('folder_relocation_approval_mismatch')
  if (plan.manifest.bindings.some(b => b.identity.kind === 'reviewed_recreation' && b.identity.reviewedByUserId !== actor.actorUserId)) fail('folder_relocation_approval_mismatch')
  for (const binding of plan.manifest.bindings) await verifySource(binding, plan.manifest.storageRootKey)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    if (!(await client.query(`SELECT 1 FROM users u WHERE u.organization_id=$1 AND u.id=$2 AND u.status='active'
      AND EXISTS(SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=u.id AND r.code='admin') FOR SHARE OF u`, [actor.organizationId, actor.actorUserId])).rowCount) fail('folder_admin_required')
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`folder-registration:${actor.organizationId}:${plan.manifest.storageRootKey}`])
    if ((await client.query("SELECT 1 FROM audit_events WHERE organization_id=$1 AND action='cases.source_folders_relocated' AND details->>'planDigest'=$2", [actor.organizationId, approvedHash])).rowCount) {
      await client.query('COMMIT')
      return { relocated: 0, alreadyApplied: true }
    }
    if ((await planSourceFolderRelocation(client, actor.organizationId, plan.manifest)).planHash !== approvedHash) fail('folder_relocation_plan_stale')
    const audit = createAuditService()
    for (const binding of plan.manifest.bindings) {
      if (binding.identity.kind === 'reviewed_recreation' || binding.identity.kind === 'workspace' || binding.plateCorrectionRequestId) {
        await verifySource(binding, plan.manifest.storageRootKey)
      }
      const previous = binding.previousLocation, version = previous.version + 1
      if (binding.plateCorrectionRequestId) {
        const request = (await client.query('SELECT actor_user_id,details FROM audit_events WHERE organization_id=$1 AND id=$2',
          [actor.organizationId, binding.plateCorrectionRequestId])).rows[0]
        const changed = await client.query(`UPDATE cases SET plate=$3,plate_normalized=$4,version=version+1,updated_at=now()
          WHERE organization_id=$1 AND id=$2 AND version=$5 RETURNING version`,
        [actor.organizationId, binding.caseId, request.details.correctedPlate, request.details.correctedPlateNormalized, binding.expectedCaseVersion])
        if (changed.rowCount !== 1) fail('folder_relocation_case_changed')
        await audit.record(client, { ...actor, action: 'case.plate_folder_corrected', entityType: 'case', entityId: binding.caseId,
          details: { correctionRequestId: binding.plateCorrectionRequestId, requestedByUserId: request.actor_user_id,
            previousPlate: request.details.previousPlate, plate: request.details.correctedPlate,
            previousRelativePath: previous.relativePath, relativePath: binding.relativePath,
            sourceFolderId: binding.sourceFolderId, fromVersion: binding.expectedCaseVersion, toVersion: changed.rows[0].version } })
      }
      await client.query(`UPDATE case_locations SET relative_path=$1,source='imported',verification_status='pending',version=version+1,updated_at=now()
        WHERE organization_id=$2 AND id=$3`, [binding.relativePath, actor.organizationId, previous.id])
      // Live identity + absent old path attest a completed physical move. Keep its path chain
      // so immutable document versions and tracked-file approvals follow the same case.
      await client.query(`INSERT INTO case_location_history(id,organization_id,case_id,storage_root_key,relative_path,previous_storage_root_key,previous_relative_path,verification_status,source,changed_by_user_id,request_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,'pending','system',$8,$9)`, [uuidv7(), actor.organizationId, binding.caseId, plan.manifest.storageRootKey, binding.relativePath, previous.storageRootKey, previous.relativePath, actor.actorUserId, actor.requestId])
      const evidence = { identity: binding.identity, previousLocation: previous, decision: plan.manifest.decision, planDigest: approvedHash, physicallyClosed: binding.physicallyClosed, preservedLifecycleStatus: binding.expectedLifecycleStatus }
      if (binding.identity.kind === 'registered' || ('previousSourceFolderId' in binding.identity && binding.identity.previousSourceFolderId !== null)) {
        await client.query(`UPDATE case_folder_registrations SET source_relative_path=$1,evidence=evidence||jsonb_build_object('lastRelocation',$2::jsonb),source_folder_id=$5
          WHERE organization_id=$3 AND case_id=$4`, [binding.relativePath, JSON.stringify(evidence), actor.organizationId, binding.caseId, binding.sourceFolderId])
      } else {
        await client.query(`INSERT INTO case_folder_registrations(id,organization_id,case_id,storage_root_key,source_folder_id,source_relative_path,evidence,plan_hash,created_by_user_id)
          VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)`, [uuidv7(), actor.organizationId, binding.caseId, plan.manifest.storageRootKey, binding.sourceFolderId, binding.relativePath, JSON.stringify(evidence), approvedHash, actor.actorUserId])
      }
      await enqueueVerifyJob(client, { organizationId: actor.organizationId, type: 'verify_case_location', targetType: 'case_location', targetId: previous.id, targetVersion: version,
        payload: { storageRootKey: plan.manifest.storageRootKey, relativePath: binding.relativePath, kind: 'directory', declaredHash: null, declaredSize: null } })
      await audit.record(client, { ...actor, action: 'case.location_updated', entityType: 'case', entityId: binding.caseId, details: evidence })
    }
    await audit.record(client, { ...actor, action: 'cases.source_folders_relocated', entityType: 'organization', entityId: actor.organizationId, details: { planDigest: approvedHash, relocated: plan.manifest.bindings.length, businessRecordsPreserved: true } })
    await client.query('COMMIT')
    return { relocated: plan.manifest.bindings.length, alreadyApplied: false }
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}
