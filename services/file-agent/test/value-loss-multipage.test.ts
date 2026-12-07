import { expect, it } from 'vitest'
import { reconcileReportCosts, type CostReview } from '../src/value-loss-research/report-costs.js'
import type { ReportEvidence } from '../src/value-loss-research/report.js'

const sha256 = 'a'.repeat(64)
const make = (page: number, text: string, y: number, col: number): ReportEvidence =>
  ({ page, box: [col * 100, y, col * 100 + 30, y + 8], method: 'pdf-text', text })
const headers = ['Parça adı', 'İşlem', 'Adet', 'Birim fiyat', 'Brüt tutar', 'İskonto', 'Net tutar', 'KDV', 'KDV dahil']
const line = ['Ön kapı', 'Onarım', '1', '100,00', '100,00', '10,00', '90,00', '18,00', '108,00']

function input() {
  const pages = [1, 2]
  const review: CostReview = {
    reportSha256: sha256, confirmationSha256: 'b'.repeat(64),
    tables: pages.map(page => ({
      region: { page, box: [0, 27, 850, 140] },
      vehicleAnchor: { page, box: [0, 0, 250, 13] },
      continuation: { tableId: 'P-1', reference: { page, box: [0, 14, 250, 25] } },
      wrappedDescriptions: true,
    })),
  }
  const cells = pages.flatMap(page => [
    make(page, 'Hasarlı araç plakası: 06 BBB 123', 4, 0),
    make(page, 'Tablo no: P-1', 15, 0),
    ...headers.map((text, col) => make(page, text, 30, col)),
    ...line.map((text, col) => make(page, text, 50, col)),
    make(page, 'dış panel', 62, 0),
  ])
  cells.push(make(2, 'Genel toplam', 100, 0), make(2, '216,00', 100, 8))
  return { sha256, targetIndex: 1, vehicles: [{ index: 1, plates: ['06BBB123'] }], cells, review, raster: [] }
}

it('joins explicitly identified consecutive pages, retaining wrapped descriptions and reconciling the printed grand total', () => {
  const result = reconcileReportCosts(input())
  expect(result).toMatchObject({ status: 'reconciled', tables: [
    { tableId: 'P-1', totalKurus: 10800, rows: [{ description: 'Ön kapı dış panel' }] },
    { tableId: 'P-1', totalKurus: 10800, printedTotalKurus: 21600 },
  ] })
})

it('blocks a wrong continuation ID, missing page and a mismatched final total', () => {
  const source = input()
  const replace = (from: string, to: string) =>
    source.cells.map(cell => cell.page === 2 && cell.text === from ? { ...cell, text: to } : cell)
  expect(reconcileReportCosts({ ...source, cells: replace('Tablo no: P-1', 'Tablo no: P-2') }))
    .toMatchObject({ reason: 'continuation_unverified' })
  expect(reconcileReportCosts({ ...source, review: { ...source.review, tables: source.review.tables.slice(0, 1) } }))
    .toMatchObject({ reason: 'continuation_unverified' })
  expect(reconcileReportCosts({ ...source, cells: replace('216,00', '215,00') }))
    .toMatchObject({ reason: 'continuation_total_mismatch' })
})

const archive = new URL('../../../.local/deger-kaybi-arastirma/dilim3-kor-kabul/R0002.pdf', import.meta.url)
const actual = await import('node:fs/promises').then(fs => fs.readFile(archive)).catch(() => undefined)
it.runIf(actual !== undefined)('reconciles a masked nine-page archive report summary without binding its continued tables', async () => {
  const { extractExpertReport } = await import('../src/value-loss-research/report-pdf.js')
  const result = await extractExpertReport(actual!, { summaryRegions: [{ page: 8, box: [365, 394, 585, 457] }] })
  expect(result.printedSummaries).toMatchObject([{
    status: 'balanced', netKurus: 96476484, vatKurus: 19295297, totalKurus: 115771781,
  }])
  expect(result.costReconciliation).toMatchObject({ status: 'review', reason: 'claim_vehicle_unverified' })
})

it('proves the printed carry between consecutive pages without double counting it', () => {
  const source = input()
  const first = [make(1, 'Sonraki sayfaya devir', 100, 0), make(1, '108,00', 100, 8)]
  const second = [make(2, 'Önceki sayfadan devir', 42, 0), make(2, '108,00', 42, 8)]
  expect(reconcileReportCosts({ ...source, cells: [...source.cells, ...first, ...second] })).toMatchObject({
    status: 'reconciled', tables: [{ carryOut: 10800 }, { carryIn: 10800, printedTotalKurus: 21600 }],
  })
  expect(reconcileReportCosts({ ...source, cells: [...source.cells, ...first] })).toMatchObject({ reason: 'continuation_carry_mismatch' })
  expect(reconcileReportCosts({ ...source, cells: [...source.cells, ...first, second[0]!, make(2, '107,00', 42, 8)] }))
    .toMatchObject({ reason: 'continuation_carry_mismatch' })
})
