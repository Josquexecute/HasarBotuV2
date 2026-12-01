import { caseFolderIdentitySchema, type CaseFolderIdentity } from '@hasarbotu/contracts'
import type { Queryable } from '../db/executor.js'

/** Workspace IDs survive moves. An evidence-backed cloud reassignment supersedes creation provenance. */
export const caseFolderIdentitySql = `COALESCE(
  (SELECT jsonb_build_object('kind','workspace','workspaceId',min(w.id::text))
   FROM case_workspace_provisionings w
   WHERE w.organization_id=l.organization_id AND w.case_id=l.case_id AND w.status='ready'
     AND NOT EXISTS (SELECT 1 FROM case_folder_registrations b
       WHERE b.organization_id=w.organization_id AND b.evidence ? 'identityRepair' AND (
         (b.case_id=w.case_id AND b.evidence->>'workspaceId' IS DISTINCT FROM w.id::text)
         OR (b.case_id<>w.case_id AND b.evidence->>'workspaceId'=w.id::text)))
   HAVING count(*) = 1),
  (SELECT jsonb_build_object('kind','pcloud','sourceFolderId',r.source_folder_id,'registrationId',r.id)
   FROM case_folder_registrations r
   WHERE r.organization_id=l.organization_id AND r.case_id=l.case_id AND r.storage_root_key=l.storage_root_key)
)`

export async function readLocationFolderIdentity(db: Queryable, organizationId: string, locationId: string): Promise<CaseFolderIdentity | null> {
  const row = (await db.query(`SELECT ${caseFolderIdentitySql} AS identity FROM case_locations l
    WHERE l.organization_id=$1 AND l.id=$2`, [organizationId, locationId])).rows[0]
  return caseFolderIdentitySchema.nullable().parse(row?.identity ?? null)
}
