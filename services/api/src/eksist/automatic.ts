import type pg from 'pg'
import { eksistCaseDataSchema, type CaseListItem, type EksistCaseData, type QuickCaseCreate } from '@hasarbotu/contracts'
import { eksistKey, getEksistFieldValues, matchEksistReference, parseEksist } from '@hasarbotu/domain'
import { uuidv7 } from '@hasarbotu/database'
import { ReferenceCheckError } from '../cases/write-store.js'
import { selectServiceContact } from '../cases/service-contact.js'

export class ExistingSource extends Error {
  constructor(readonly caseId: string) { super('existing_source') }
}

/** Reparse the stored original, never trust browser-supplied names or vehicle fields. */
export async function prepareEksistSource(client: pg.PoolClient, organizationId: string, source: NonNullable<QuickCaseCreate['source']>): Promise<{
  snapshot: EksistCaseData
  text: string
  extracted: ReturnType<typeof parseEksist>
  fields: { insurerId: string; expertUserId: string | undefined; serviceId: string | undefined; notificationFormNumber: string }
}> {
  const { id: sourceId, serviceRevision } = source
  const reference = source.reference.toUpperCase()
  // Lock both identities before issuing a number, including when the same source is uploaded again.
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`eksist:${organizationId}:${reference}`])
  const selected = await client.query<{ case_id: string | null; source_hash: string; raw_text: string; extraction_method: string }>(
    'SELECT case_id,source_hash,raw_text,extraction_method FROM eksist_sources WHERE organization_id=$1 AND id::text=$2 FOR UPDATE', [organizationId, sourceId])
  const row = selected.rows[0]
  if (!row) throw new ReferenceCheckError('source.id')
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`eksist-hash:${organizationId}:${row.source_hash}`])
  const previous = await client.query<{ case_id: string }>('SELECT case_id FROM eksist_sources WHERE organization_id=$1 AND (request_reference=$2 OR source_hash=$3) AND case_id IS NOT NULL', [organizationId, reference, row.source_hash])
  const existing = row.case_id ?? previous.rows[0]?.case_id
  if (existing) throw new ExistingSource(existing)
  const text = row.raw_text
  const data = parseEksist(text)
  if (source.insurerReview) {
    const name = getEksistFieldValues(text, 'Sigorta Şirketi').find(name => name === source.insurerReview!.name)
    if (!name || !source.insurerReview.confirmed) throw new ReferenceCheckError('insurerId', 'eksist_source_conflict')
    data.insurer = name
    data.conflicts = data.conflicts.filter(field => field !== 'sigortasirketi')
  }
  // Turkish I/İ cannot be inferred from OCR text. Keep the original as evidence
  // and require a source-checked name; never silently replace identity letters.
  if (row.extraction_method === 'ocr') {
    if (!source.expertReview?.confirmed) throw new ReferenceCheckError('expertUserId', 'eksist_expert_review_required')
    data.expert = source.expertReview.name
  } else if (source.expertReview) throw new ReferenceCheckError('expertUserId', 'eksist_expert_review_not_allowed')
  for (const [field, value] of Object.entries({ insurerId: data.insurer, expertUserId: data.expert, notificationFormNumber: data.assignmentDate })) {
    if (!value) throw new ReferenceCheckError(field, 'eksist_source_required')
  }
  const requiredVehicle = ['Plaka', 'Marka', 'Araç Tipi', 'Model Yılı', 'Araç Tarife Grubu', 'Motor No', 'Şasi No']
  if (requiredVehicle.some(label => !data.vehicleFields[label])) throw new ReferenceCheckError('vehicle', 'eksist_vehicle_incomplete')
  const bodyLabels = ['Araç Cinsi', 'Kasa Tipi', 'Kasa Cinsi', 'Gövde Tipi', 'Araç Gövde Tipi', 'Kasa / Araç Yapısı']
  if (data.conflicts.some(field => ['sigortasirketi', 'eksperadsoyad', 'eksperatamatarihi', 'levhano', 'tuzeleksperlevhano', ...requiredVehicle.map(eksistKey), ...bodyLabels.map(eksistKey)].includes(field))) {
    throw new ReferenceCheckError('source.id', 'eksist_source_conflict')
  }
  if (!serviceRevision && data.conflicts.some(field => ['tamirhaneadunvan', 'tamirhanesoyad'].includes(field))) throw new ReferenceCheckError('serviceId', 'use_service_revision')
  const parsed = eksistCaseDataSchema.safeParse({ sourceId, assignmentDate: data.assignmentDate, assignmentDateText: data.assignmentDateText, insurerName: data.insurer, expertName: data.expert, expertLicenseNumber: data.expertLicenseNumber, corporateExpertLicenseNumber: data.corporateExpertLicenseNumber, serviceName: serviceRevision?.name ?? data.service, serviceRevised: serviceRevision !== undefined, vehicleFields: data.vehicleFields })
  if (!parsed.success) throw new ReferenceCheckError('source.id', 'eksist_source_invalid')
  const snapshot = parsed.data
  // Name lookup/creation and the case/source commit share one transaction.
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`eksist-insurer:${organizationId}`])
  const insurers = await client.query<{ id: string; name: string }>('SELECT id,name FROM insurers WHERE organization_id=$1 AND is_active', [organizationId])
  let insurerId = matchEksistReference(data.insurer, insurers.rows, true)
  if (!insurerId) {
    const result = await client.query<{ id: string; is_active: boolean }>(`INSERT INTO insurers(id,organization_id,name) VALUES($1,$2,$3) ON CONFLICT(organization_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id,is_active`, [uuidv7(), organizationId, data.insurer])
    if (!result.rows[0]!.is_active) throw new ReferenceCheckError('insurerId', 'inactive_or_ineligible_reference')
    insurerId = result.rows[0]!.id
  }
  const experts = await client.query<{ id: string; name: string }>(`SELECT u.id,u.display_name AS name FROM users u WHERE u.organization_id=$1 AND u.status='active' AND EXISTS(SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=u.id AND r.code='expert')`, [organizationId])
  const nameKey = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR')
  const matchedExperts = experts.rows.filter(expert => nameKey(expert.name) === nameKey(data.expert))
  const serviceId = snapshot.serviceName ? await selectServiceContact(client, organizationId, { name: snapshot.serviceName }) : null
  return {
    snapshot, text, extracted: data,
    fields: {
      notificationFormNumber: snapshot.assignmentDateText, insurerId,
      expertUserId: matchedExperts.length === 1 ? matchedExperts[0]!.id : undefined,
      serviceId: serviceId ?? undefined,
    },
  }
}

/** Batched opt-in enrichment keeps existing strict read clients compatible. */
export async function withEksistData(pool: pg.Pool, organizationId: string, items: readonly CaseListItem[]): Promise<CaseListItem[]> {
  if (!items.length) return []
  const rows = await pool.query<{ case_id: string; automatic: unknown }>(`SELECT DISTINCT ON(case_id) case_id,reviewed_fields->'automatic' AS automatic FROM eksist_sources WHERE organization_id=$1 AND case_id=ANY($2::uuid[]) AND reviewed_fields ? 'automatic' ORDER BY case_id,created_at DESC,id DESC`, [organizationId, items.map(item => item.id)])
  const byCase = new Map(rows.rows.map(row => [row.case_id, eksistCaseDataSchema.parse(row.automatic)]))
  return items.map(item => { const eksist = byCase.get(item.id); return eksist ? { ...item, eksist } : item })
}
