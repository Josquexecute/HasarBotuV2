import pg from 'pg'
import { isAbsolute } from 'node:path'
import { caseFolderIdentitySchema, idSchema, pcloudFolderMarkerName, pcloudFolderMarkerSchema } from '@hasarbotu/contracts'
import { caseFolderIdentitySql } from '../services/api/dist/storage/folder-identity.js'
import { checkCaseFolderIdentity } from '../services/file-agent/dist/folder-identity.js'

const organizationId = idSchema.parse(process.argv[2])
const requestedMarkerCases = new Set(process.argv.slice(3).map(value => idSchema.parse(value)))
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw Error('DATABASE_URL_REQUIRED')
const roots = JSON.parse(process.env.HASARBOTU_AGENT_ROOTS ?? '{}')
if (!roots || typeof roots !== 'object' || Array.isArray(roots) || !Object.keys(roots).length
  || !Object.values(roots).every(root => typeof root === 'string' && isAbsolute(root))) {
  throw Error('ABSOLUTE_AUDIT_ROOTS_REQUIRED')
}
const freshness = {
  toolPath: process.env.HASARBOTU_AGENT_FRESHNESS_GATE_TOOL_PATH,
  pcloudLocalDatabasePath: process.env.HASARBOTU_AGENT_PCLOUD_DB_PATH,
  topLevelFolderName: process.env.HASARBOTU_AGENT_PCLOUD_TOP_LEVEL_FOLDER,
  attestationStoreDirectory: process.env.HASARBOTU_AGENT_ATTESTATION_STORE,
}
const db = new pg.Client({ connectionString: databaseUrl, application_name: 'hasarbotu-folder-identity-audit' })
try {
  await db.connect()
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  const cases = (await db.query(`SELECT c.id,c.office_number AS "officeNumber",l.storage_root_key,l.relative_path,
    l.verification_status,${caseFolderIdentitySql} AS identity FROM cases c LEFT JOIN case_locations l
    ON l.organization_id=c.organization_id AND l.case_id=c.id WHERE c.organization_id=$1 ORDER BY c.id`, [organizationId])).rows
  await db.query('COMMIT')
  const counts = { matched: 0, mismatch: 0, unproven: 0 }
  const review = []
  const markerPlans = []
  for (const row of cases) {
    const root = Object.hasOwn(roots, row.storage_root_key) ? roots[row.storage_root_key] : undefined
    const identity = caseFolderIdentitySchema.safeParse(row.identity)
    const status = root && identity.success ? await checkCaseFolderIdentity(root, row.relative_path, identity.data,
      Object.values(freshness).every(Boolean) ? freshness : undefined) : 'unproven'
    counts[status]++
    if (status !== 'matched') review.push({ caseId: row.id, officeNumber: row.officeNumber, status })
    if (requestedMarkerCases.has(row.id) && status === 'matched' && row.verification_status === 'verified'
      && identity.success && identity.data.kind === 'pcloud') {
      const { registrationId, sourceFolderId } = identity.data
      markerPlans.push({ caseId: row.id, storageRootKey: row.storage_root_key, fileName: pcloudFolderMarkerName,
        content: pcloudFolderMarkerSchema.parse({ schemaVersion: 'hasarbotu-pcloud-folder/1', registrationId, sourceFolderId }) })
    }
  }
  console.log(JSON.stringify({ readOnly: true, counts, review, ...(requestedMarkerCases.size ? { markerPlans,
    markerCasesUnverified: [...requestedMarkerCases].filter(caseId => !markerPlans.some(plan => plan.caseId === caseId)) } : {}) }, null, 2))
} catch {
  console.error('FOLDER_IDENTITY_AUDIT_FAILED')
  process.exitCode = 1
} finally {
  await db.end()
}
