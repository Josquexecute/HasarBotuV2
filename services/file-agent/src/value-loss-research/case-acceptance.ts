import { createHmac } from 'node:crypto'
import { unzipSync } from 'fflate'
import { CaseFilesError } from '../case-files.js'
import { researchDigest } from './case-package.js'
import { labelKey } from './normalize.js'
import type { extractExpertReport } from './report-pdf.js'
import type { ReportEvidence } from './report.js'

type BindingContext = {
  organizationId: string
  caseId: string
  reportPath: readonly string[]
  reportSha256: string
  vehicleIndex: number
}

export function bindingRecordName(secret: Buffer, proof: Buffer) {
  return 'Hasar-Arac-Bagi-' + createHmac('sha256', secret).update('damage-vehicle-binding/2\0').update(proof).digest('hex') + '.json'
}

export function matchesBindingRecord(secret: Buffer, name: string, proof: Buffer, context: BindingContext) {
  if (name !== bindingRecordName(secret, proof)) return false
  const record = JSON.parse(proof.toString('utf8'))
  return record.version === 2 && record.status === 'operator-confirmed'
    && record.organizationId === context.organizationId && record.caseId === context.caseId
    && record.reportSha256 === context.reportSha256 && record.vehicleIndex === context.vehicleIndex
    && JSON.stringify(record.reportPath) === JSON.stringify(context.reportPath)
}

export function researchCaseAcceptance(complete: boolean, rowsVerified: boolean, requested: boolean, technicalPilot: boolean) {
  if (!requested) return 'pending'
  if (!complete) throw new CaseFilesError(409, 'research_evidence_incomplete')
  if (!rowsVerified || technicalPilot) throw new CaseFilesError(409, 'research_binding_required')
  return 'accepted'
}

export function requireApplicationAcceptancePackage(bytes: Buffer, digest: string, context: {
  organizationId: string; applicationId: string; entryId: string; reportSha256: string; vehicleIndex: number
}, damage: Buffer, resolution?: Buffer) {
  if (researchDigest(bytes) !== digest) throw new CaseFilesError(409, 'research_package_changed')
  let manifest
  try {
    const files = unzipSync(bytes, { filter: entry => entry.name === 'manifest.json' && entry.originalSize <= 16_384 })
    manifest = JSON.parse(Buffer.from(files['manifest.json']!).toString('utf8'))
  } catch { throw new CaseFilesError(409, 'research_package_changed') }
  if (manifest?.version !== 1 || manifest.ownerKind !== 'value_loss_application' || manifest.status !== 'complete'
    || manifest.technicalPilot !== false || !Object.entries(context).every(([key, value]) => manifest[key] === value)
    || !Array.isArray(manifest.proof) || manifest.proof.some((item: { name?: unknown; sha256?: unknown } | null) =>
      !item || typeof item.name !== 'string' || typeof item.sha256 !== 'string')) {
    throw new CaseFilesError(409, 'research_evidence_incomplete')
  }
  const proof = new Map(manifest.proof.map((item: { name: string; sha256: string }) => [item.name, item.sha256]))
  if (proof.get('eksper-raporu.pdf') !== context.reportSha256 || proof.get('hasar-arac-bagi.json') !== researchDigest(damage)
    || proof.get('motor-yakit-dogrulamasi.json') !== (resolution && researchDigest(resolution))) {
    throw new CaseFilesError(409, 'research_binding_required')
  }
}

type ParsedReport = Awaited<ReturnType<typeof extractExpertReport>>

export function findDamageReviewSource(report: Pick<ParsedReport, 'vehicles' | 'text' | 'pageCount'>, vehicleIndex: number,
  selection: { page: number; firstTablePage: number; lastTablePage: number; excerpt: string }) {
  const { page, firstTablePage, lastTablePage, excerpt } = selection
  const vehicle = report.vehicles[vehicleIndex]
  if (!vehicle || firstTablePage > lastTablePage || lastTablePage > report.pageCount
    || (page !== vehicle.heading.page && (page < firstTablePage || page > lastTablePage))) return
  const needle = labelKey(excerpt)
  if (!needle) return
  const hits = report.text.filter(line => line.page === page && line.method === 'pdf-text' && labelKey(line.text).includes(needle))
  if (hits.length !== 1) return
  const hit = hits[0]!
  const anchorsFor = (candidate: typeof vehicle) => [candidate.heading, ...(['plate', 'vin'] as const).flatMap(key => {
    const observations = candidate.fields[key] ?? []
    const first = observations[0]
    return first && observations.every(item => item.valid && item.value === first.value) ? observations.map(item => item.source) : []
  })]
  const coversHit = (anchor: ReportEvidence) => anchor.method === 'pdf-text' && anchor.page === hit.page
    && anchor.box[0] <= hit.box[0] && anchor.box[1] <= hit.box[1] && anchor.box[2] >= hit.box[2] && anchor.box[3] >= hit.box[3]
  if (!anchorsFor(vehicle).some(coversHit)
    || report.vehicles.some((other, index) => index !== vehicleIndex && anchorsFor(other).some(coversHit))) return
  return hit
}
