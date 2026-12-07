import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { extractExpertReport } from '../src/value-loss-research/report-pdf.js'
import { reconcileReportCosts, type CostReview } from '../src/value-loss-research/report-costs.js'
import type { ReportEvidence } from '../src/value-loss-research/report.js'

const sha256 = 'a'.repeat(64)
const cell = (text: string, y: number, col: number): ReportEvidence =>
  ({ page: 1, box: [col * 100, y, col * 100 + 32, y + 9], text, method: 'pdf-text' })

function ledger() {
  const header = ['Parça adı', 'İşlem', 'Adet', 'Birim fiyat', 'Brüt tutar', 'İskonto', 'Net tutar', 'KDV', 'KDV dahil']
  const rows = ['Yedek parça', 'Değişim', 'Onarım', 'Boya', 'İşçilik'].flatMap((kind, index) =>
    ['Kalem ' + index, kind, '2', '100,00', '200,00', '20,00', '180,00', '36,00', '216,00']
      .map((text, col) => cell(text, 40 + index * 15, col)))
  const review: CostReview = { reportSha256: sha256, confirmationSha256: 'b'.repeat(64),
    tables: [{ region: { page: 1, box: [0, 24, 850, 130] }, vehicleAnchor: { page: 1, box: [0, 0, 200, 20] } }] }
  return {
    sha256, review, targetIndex: 1, raster: [],
    vehicles: [{ index: 0, plates: ['34AAA123'] }, { index: 1, plates: ['06BBB123'] }],
    cells: [
      cell('Hasarlı araç plakası: 06 BBB 123', 5, 0),
      ...header.map((text, col) => cell(text, 25, col)), ...rows,
      cell('Genel toplam', 120, 0), cell('1.080,00', 120, 8),
    ],
  }
}

describe('source-bound cost reconciliation', () => {
  it('keeps five operation types and reconciles printed quantity, discount, VAT and total in kuruş', () => {
    const result = reconcileReportCosts(ledger())
    expect(result).toMatchObject({ status: 'reconciled', vehicleIndex: 1, tables: [{ totalKurus: 108000 }] })
    expect(result.status === 'reconciled' && result.tables[0]?.rows.map(item => item.kind))
      .toEqual(['part', 'replacement', 'repair', 'paint', 'labor'])
  })

  it('blocks reassignment to the other car, duplicate plate and a second intervening heading', () => {
    const input = ledger()
    expect(reconcileReportCosts({ ...input, targetIndex: 0 })).toMatchObject({ reason: 'table_vehicle_unverified' })
    expect(reconcileReportCosts({ ...input, vehicles: [...input.vehicles, { index: 2, plates: ['06BBB123'] }] }))
      .toMatchObject({ reason: 'table_vehicle_unverified' })
    const distant = { ...input.review, tables: [{ ...input.review.tables[0]!,
      region: { page: 1, box: [0, 40, 850, 130] as const } }] }
    expect(reconcileReportCosts({ ...input, review: distant, cells: [...input.cells, cell('Karşı araç', 29, 0)] }))
      .toMatchObject({ reason: 'table_scope_conflict' })
  })

  it('blocks source changes, overlapping raster, missing discount, row and grand-total discrepancies', () => {
    const input = ledger()
    expect(reconcileReportCosts({ ...input, sha256: 'c'.repeat(64) })).toMatchObject({ reason: 'table_scope_unverified' })
    expect(reconcileReportCosts({ ...input, raster: [input.review.tables[0]!.region] }))
      .toMatchObject({ reason: 'raster_requires_review' })
    const discount = input.cells.find(item => item.text === '20,00')!
    expect(reconcileReportCosts({ ...input, cells: input.cells.filter(item => item !== discount) }))
      .toMatchObject({ reason: 'row_incomplete' })
    expect(reconcileReportCosts({ ...input, cells: input.cells.map(item => item === discount ? { ...item, text: '21,00' } : item) }))
      .toMatchObject({ reason: 'row_amount_mismatch' })
    expect(reconcileReportCosts({ ...input, cells: [...input.cells.slice(0, -1), cell('1.081,00', 120, 8)] }))
      .toMatchObject({ reason: 'table_amount_mismatch' })
  })
})

const root = new URL('../../../.local/deger-kaybi-arastirma/dilim2-kor-kabul/', import.meta.url)
const manifest = await readFile(new URL('fixtures.json', root), 'utf8')
  .then(text => JSON.parse(text) as { id: string; pdf: string; sha256: string; synthetic_claim_plate: string | null }[], () => [])
const expectedRoles: Record<string, string[]> = {
  R0001: ['insured'], R0002: [], R0003: [], R0021: ['insured', 'victim'],
  R0022: [], R0047: ['insured', 'victim'],
}

describe.runIf(manifest.length > 0)('local real archive projection with held-out expectations', () => {
  it.each(Object.keys(expectedRoles))('%s never assigns unattributed damage to a claim vehicle', async id => {
    const fixture = manifest.find(item => item.id === id)!
    const bytes = await readFile(new URL(fixture.pdf, root))
    const result = await extractExpertReport(bytes, fixture.synthetic_claim_plate
      ? { claim: { plate: fixture.synthetic_claim_plate, sourceSha256: sha256 } } : {})
    expect(result.sha256).toBe(fixture.sha256)
    expect(result.vehicles.map(item => item.role)).toEqual(expectedRoles[id])
    expect(result.target.status).not.toBe('matched')
    expect(result.costReconciliation).toMatchObject({ status: 'review', reason: 'claim_vehicle_unverified' })
  })
})

it.runIf(manifest.some(item => item.id === 'R0003'))('balances the three printed amounts in a masked actual report', async () => {
  const fixture = manifest.find(item => item.id === 'R0003')!
  const report = await extractExpertReport(await readFile(new URL(fixture.pdf, root)), {
    summaryRegions: [
      { page: 5, box: [290, 112, 570, 157] },
      { page: 4, box: [330, 496, 570, 531], kind: 'parts_discount' },
    ],
  })
  expect(report.printedSummaries).toMatchObject([{
    status: 'balanced', netKurus: 5262974, vatKurus: 542595, totalKurus: 5805569,
  }, { status: 'balanced', grossKurus: 3693642, discountKurus: 980668, netKurus: 2712974 }])
  expect(report.costReconciliation.status).toBe('review')
})
