import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { uuidv7 } from '@hasarbotu/database'
import type { Queryable } from '../src/db/executor.js'

export async function seedFolderIdentity(db: Queryable, root: string, caseId: string) {
  const id = uuidv7()
  const row = (await db.query(`INSERT INTO case_workspace_provisionings(id,organization_id,case_id,storage_root_key,relative_path,status)
    SELECT $1,organization_id,case_id,storage_root_key,relative_path,'ready' FROM case_locations WHERE case_id=$2 RETURNING relative_path`,
  [id, caseId])).rows[0]
  if (!row) throw Error('Expected a case folder fixture')
  await writeFile(join(root, row.relative_path, '.hasarbotu-workspace.json'), JSON.stringify({ schemaVersion: 'hasarbotu-workspace/1', workspaceId: id }))
  return id
}
