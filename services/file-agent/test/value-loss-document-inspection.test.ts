import { describe, expect, it } from 'vitest'
import { inspectArchiveDocument } from '../src/value-loss-research/document-inspection.js'
import { parseReportEvidence, type ReportEvidence } from '../src/value-loss-research/report.js'

function heading(text: string, overrides: Partial<ReportEvidence> = {}): ReportEvidence {
  return { text, page: 1, box: [32, 42, 280, 54], method: 'pdf-text', ...overrides }
}

describe('archive PDF document candidates', () => {
  it('extracts the variant and the year from the observed kasko and traffic report labels', () => {
    const variant = '208 ACTIVE 1.2 PURETECH 82 ETG5 S&S FL'
    const layouts = [
      ['SİGORTALI ARAÇ BİLGİLERİ', 'Marka: PEUGEOT', `Araç Tip: ${variant}`, 'Model: 2017'],
      ['TAZMİNAT TALEP EDEN ARAÇ BİLGİLERİ', `Markası ve Tipi: PEUGEOT-${variant}`, 'Modeli ve Cinsi: 2017'],
    ]
    for (const lines of layouts) {
      const rows = lines.map((line, i) => heading(line, { box: [32, 42 + i * 15, 280, 54 + i * 15] }))
      const typeSource = rows.find(row => row.text.includes(variant))
      const report = parseReportEvidence(rows)
      expect(report.vehicles[0]?.fields).toMatchObject({
        brand: [{ value: 'PEUGEOT', valid: true }],
        type: [{ value: variant, valid: true }],
        modelYear: [{ value: '2017', valid: true }],
        model: [{ value: '208', valid: true, source: typeSource }],
        trim: [{ value: 'Active', valid: true, source: typeSource }],
        engine: [{ value: '1.2 PureTech', valid: true, source: typeSource }],
        fuel: [{ value: 'Benzin', valid: true, source: typeSource }],
        transmission: [{ value: 'ETG5', valid: true, source: typeSource }],
        body: [{ value: 'Hatchback', valid: true, source: typeSource }],
      })
      expect(report.target.status).toBe('missing')
    }
  })

  it.each([
    ['ARAÇ TESCİL BELGESİ', 'registration'],
    ['VEKÂLETNAME', 'power-of-attorney'],
    ['MADDİ HASARLI TRAFİK KAZASI TESPİT TUTANAĞI', 'accident-report'],
    ['ONARIM FATURASI', 'repair-invoice'],
    ['DEĞER KAYBI BAŞVURU DİLEKÇESİ', 'application-letter'],
    ['ARAÇ DEĞER KAYBI RAPORU', 'value-loss-report'],
    ['TSB KASKO DEĞER LİSTESİ', 'tsb'],
    ['RAYİÇ EMSAL İLAN', 'market-comparable'],
  ] as const)('recognizes %s with its physical source', (text, category) => {
    expect(inspectArchiveDocument([heading(text)], false)).toEqual({
      category, basis: 'heading', source: { page: 1, box: [32, 42, 280, 54], method: 'pdf-text' },
    })
  })

  it('keeps conflicting, generic, and weak OCR headings unresolved', () => {
    const report = heading('KESİN EKSPER RAPORU')
    expect(inspectArchiveDocument([report], true).category).toBe('expert-report-candidate')
    expect(inspectArchiveDocument([report], false)).toEqual({ category: 'unknown' })
    expect(inspectArchiveDocument([report, heading('ARAÇ TESCİL BELGESİ', { page: 3 })], true)).toMatchObject({
      category: 'unknown', alternatives: [
        { category: 'expert-report-candidate', source: { page: 1 } }, { category: 'registration', source: { page: 3 } },
      ],
    })
    expect(inspectArchiveDocument([heading('E-FATURA')], false)).toEqual({ category: 'unknown' })
    expect(inspectArchiveDocument([heading('VEKÂLETNAME', { method: 'regional-ocr', confidence: 40 })], false)).toEqual({ category: 'unknown' })
  })

  it('recognizes the two observed insurer layouts without assigning the claim', () => {
    const registration = heading('SİGORTALI ARAÇ TESCİL BELGESİ BİLGİLERİ', { page: 2 })
    const insurance = heading('MOTORLU ARAÇ SİGORTALARI EKSPERTİZ RAPORU', { box: [119, 191, 570, 205] })
    const valueLoss = heading('DEĞER KAYBI EKSPERTİZ RAPORU', { box: [177, 261, 620, 275] })
    expect(inspectArchiveDocument([insurance], false)).toEqual({ category: 'unknown' })
    expect(inspectArchiveDocument([insurance, heading('Eksper Rapor No'), registration], false))
      .toMatchObject({ category: 'expert-report-candidate', basis: 'expert-report-layout', source: { box: insurance.box } })
    expect(inspectArchiveDocument([valueLoss, heading('Rapor / Kayıt Tarihi'), registration], false))
      .toMatchObject({ category: 'value-loss-report', basis: 'value-loss-report-layout', source: { box: valueLoss.box } })
    expect(inspectArchiveDocument([heading('E-Arşiv Fatura'), heading('Fatura No'), heading('Değer Kaybı Ekspertiz Hizmeti')], false))
      .toMatchObject({ category: 'unknown', basis: 'valuation-service-invoice', source: { page: 1 } })
    expect(inspectArchiveDocument([heading('Tescil Tarihi'), heading('Koltuk Sayısı')], false)).toEqual({ category: 'unknown' })
  })
})
