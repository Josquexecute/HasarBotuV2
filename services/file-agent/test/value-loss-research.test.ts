import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { utils, write } from 'xlsx'
import { extractExpertReport } from '../src/value-loss-research/report-pdf.js'
import { parseReportEvidence } from '../src/value-loss-research/report.js'
import { verifyTsbValuation } from '../src/value-loss-research/tsb.js'

const root = new URL('../../../.local/deger-kaybi-arastirma/', import.meta.url)
const available = await readFile(new URL('kabul-verisi/beklenen.json', root)).then(() => true, () => false)
const vehicle = { code: '144-1282', brand: 'TOYOTA', type: 'COROLLA 1.8 HYBRID DREAM E-CVT', modelYear: 2022 }

it('verifies a TSB archive workbook whose published filename contains a space', async () => {
  const workbook = utils.book_new()
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([
    ['MARKA KODU', 'TİP KODU', 'MARKA ADI', 'TİP ADI', 2022],
    [144, 1282, vehicle.brand, vehicle.type, 1047702],
  ]), 'Smarka')
  const day = '2025-03-19'
  const source = { kind: 'historical', day, vehicle, publishedOn: '2025-03-11',
    amountKurus: 104770200, observedAt: '2026-12-04T12:00:00Z',
    url: 'https://www.tsb.org.tr/content/InsuranceArchives/MART%201.xls',
    contentType: 'application/vnd.ms-excel', bytes: write(workbook, { type: 'buffer', bookType: 'xls' }) as Buffer } as const
  expect(await verifyTsbValuation(vehicle, { kind: 'historical', day }, source)).toMatchObject({
    status: 'verified', format: 'xls', amountKurus: 104770200,
  })
  for (const separator of ['%2F', '%5C', '%2520']) {
    const url = source.url.replace('%20', separator)
    expect(await verifyTsbValuation(vehicle, { kind: 'historical', day }, { ...source, url }))
      .toEqual({ status: 'review', reason: 'invalid_source' })
  }
})

describe.runIf(available)('local anonymous acceptance evidence', () => {
  it('does not infer the claim vehicle from three role headings', async () => {
    const report = await extractExpertReport(await readFile(new URL('kabul-verisi/DK03.pdf', root)))
    expect(report.vehicles.map(item => item.role)).toEqual(['insured', 'victim', 'counterparty'])
    expect(report.target.status).toBe('missing')
  })

  it('recognizes the mixed-PDF table within the image region', async () => {
    const require = createRequire(import.meta.url)
    const languageAssetDirectory = join(dirname(require.resolve('@tesseract.js-data/tur')), '4.0.0_best_int')
    const report = await extractExpertReport(await readFile(new URL('kabul-verisi/DK04.pdf', root)), { languageAssetDirectory })
    expect(report.regions).toHaveLength(1)
    expect(report.regions[0]).toMatchObject({ status: 'review', overlappingText: false })
    expect(report.text.find(item => item.method === 'regional-ocr' && /12500/u.test(item.text))).toBeDefined()
    expect(report.target.status).toBe('candidate')
  }, 20000)

  it('distinguishes the latest workbook from the historical period and blocks mismatched amounts', async () => {
    const bytes = await readFile(new URL('kanit/tsb-202611R3.xlsx', root))
    const source = { vehicle, kind: 'current', amountKurus: 172140700,
      observedAt: '2026-12-04T12:00:00Z',
      url: 'https://www.tsb.org.tr/content/InsuranceExcelFiles/202611R3.xlsx',
      contentType: 'application/octet-stream', bytes } as const
    expect(await verifyTsbValuation(vehicle, { kind: 'current' }, source)).toMatchObject({
      status: 'verified', address: 'I13187', yearAddress: 'I2', amountKurus: 172140700,
    })
    expect(await verifyTsbValuation(vehicle, { kind: 'historical', day: '2026-11-30' }, source))
      .toEqual({ status: 'review', reason: 'period_mismatch' })
    expect(await verifyTsbValuation(vehicle, { kind: 'current' }, { ...source, amountKurus: 172502300 }))
      .toEqual({ status: 'review', reason: 'amount_mismatch' })
  }, 15000)

  it.each([
    ['SMarka202512R3.xls', '2026-01-10', '2025-12-24', 163131500],
    ['202601R1.xlsx', '2026-01-25', '2026-01-14', 165154300],
    ['Kasko_20260624.xlsx', '2026-07-08', '2026-06-24', 170115200],
    ['Kasko_20260923.xlsx', '2026-10-25', '2026-09-23', 171708900],
  ] as const)('verifies historical workbook %s against the recorded exact day', async (file, day, publishedOn, amountKurus) => {
    const bytes = await readFile(new URL('kanit/tsb-' + file, root))
    expect(await verifyTsbValuation(vehicle, { kind: 'historical', day }, {
      vehicle, kind: 'historical', day, publishedOn, amountKurus,
      observedAt: '2026-12-04T12:00:00Z',
      url: 'https://www.tsb.org.tr/content/InsuranceArchives/' + file,
      contentType: 'application/octet-stream', bytes,
    })).toMatchObject({ status: 'verified', amountKurus })
  }, 15000)
})

describe.runIf(available)('review behavior across the acceptance set', () => {
  const fromFixture = async (id: string) => extractExpertReport(await readFile(new URL('kabul-verisi/' + id + '.pdf', root)))
  it('retains role and fault candidates without promoting a report reference to a verified claim', async () => {
    const kasko = await fromFixture('DK01')
    expect(kasko.target.status).toBe('missing')
    expect(kasko.accidentDate.value).toBe('2026-01-25')
    const trafik = await fromFixture('DK02')
    expect(trafik.target).toMatchObject({ status: 'candidate', vehicleIndex: 1 })
    expect(trafik.vehicles.map(item => item.fields.faultCandidate?.[0]?.value)).toEqual(['100', '0'])
  })

  it('retains scan and overlapping native/raster regions for review', async () => {
    expect((await fromFixture('DK05')).regions[0]).toMatchObject({ status: 'pending', overlappingText: false })
    expect((await fromFixture('DK10')).regions[0]).toMatchObject({ status: 'pending', overlappingText: true })
  })

  it('preserves revision evidence and blocks conflicting dates', async () => {
    expect((await fromFixture('DK06')).revisionEvidence[0]?.text).toContain('[X] Kesin rapor')
    expect((await fromFixture('DK07')).revisionEvidence).toHaveLength(3)
    expect((await fromFixture('DK08')).accidentDate.status).toBe('conflict')
  })

  it('preserves missing equipment, mileage units and physical table pages', async () => {
    expect((await fromFixture('DK09')).vehicles[0]?.fields.trim?.[0]?.valid).toBe(false)
    expect((await fromFixture('DK11')).vehicles[0]?.fields.mileage?.[0]?.value).toBe('367500')
    expect((await fromFixture('DK12')).partCandidates.map(item => item.page)).toEqual([1, 2])
  })
})

describe('explicit plate and VIN evidence', () => {
  it('keeps a report-declared claimant distinct from the insured and leaves conflicting dates and ownership under review', () => {
    const rows = [
      [1, 'Sigortalı Araç Tescil Belgesi Bilgileri:'], [1, 'Plaka: 034-AA123'],
      [1, 'Şasi No: ABCDEF12345678901'], [2, 'Tazminat Talep Eden Araç Bilgileri'], [2, 'Plaka: 35-AB-456'],
      [2, 'Şasi No: XYZUVW12345678901'], [2, 'Sürücü Bilgileri'], [2, 'Plaka: 99 XX 999'],
      [2, 'Hasar Tarihi: 10/01/2026 10:00'], [2, 'Kaza Tarihi: 22.01.2026 - 12:30'],
    ] as const
    const report = parseReportEvidence(rows.map(([page, text], index) => ({
      page, text, method: 'pdf-text', box: [36, index * 20, 500, index * 20 + 12],
    })))
    expect(report.vehicles.map(vehicle => [vehicle.role, vehicle.fields.plate?.map(item => item.value)])).toEqual([
      ['insured', ['34AA123']], ['claimant', ['35AB456']],
    ])
    expect(report.target.status).toBe('missing')
    expect(report.accidentDate.status).toBe('conflict')
  })
  it('requires a unique vehicle and detects a supplied VIN disagreement', async () => {
    const { parseReportEvidence } = await import('../src/value-loss-research/report.js')
    const lines = [
      'Sigortalı araç:', 'Plaka: 34 AAA 123', 'Şasi: TESTVIN0123456789',
      'Mağdur araç:', 'Plaka: 06 BBB 123', 'Şasi: XYZ12345678901234',
    ].map(text => ({ page: 1, box: [10, 10, 200, 20] as const, text, method: 'pdf-text' as const }))
    const claim = { plate: '06 BBB 123', vin: 'XYZ12345678901234', sourceSha256: 'a'.repeat(64) }
    expect(parseReportEvidence(lines, claim).target).toMatchObject({ status: 'matched', vehicleIndex: 1 })
    expect(parseReportEvidence(lines, { ...claim, vin: 'ZYX12345678901234' }).target.status).toBe('conflict')
    expect(parseReportEvidence([...lines, ...lines.slice(3)], claim).target.status).toBe('conflict')
  })
})

describe('TSB workbook rejection rules', () => {
  it('rejects duplicate codes, blank prices and unobserved periods', async () => {
    const { utils, write } = await import('xlsx')
    const sourceFor = (rows: (string | number)[][]) => {
      const workbook = utils.book_new()
      utils.book_append_sheet(workbook, utils.aoa_to_sheet([
        ['Marka Kodu', 'Tip Kodu', 'Marka Adı', 'Tip Adı', 2022], ...rows,
      ]), 'Smarka')
      return { vehicle, kind: 'current' as const, observedAt: '2026-12-04T12:00:00Z', amountKurus: 10000,
        url: 'https://www.tsb.org.tr/content/InsuranceExcelFiles/test.xlsx',
        contentType: 'application/octet-stream', bytes: Uint8Array.from(write(workbook, { type: 'buffer', bookType: 'xlsx' })),
      }
    }
    const row = [144, 1282, vehicle.brand, vehicle.type, 100]
    expect(await verifyTsbValuation(vehicle, { kind: 'current' }, sourceFor([row, row])))
      .toMatchObject({ status: 'review', reason: 'vehicle_ambiguous' })
    expect(await verifyTsbValuation(vehicle, { kind: 'current' }, sourceFor([row.slice(0, 4)])))
      .toMatchObject({ status: 'review', reason: 'amount_missing' })
    expect(await verifyTsbValuation(vehicle, { kind: 'historical', day: '2026-01-15' }))
      .toMatchObject({ status: 'review', reason: 'missing_source' })
  })
})
