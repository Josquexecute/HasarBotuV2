import type { ValueLossArchiveInspectionCategory } from '@hasarbotu/contracts'
import { labelKey } from './normalize.js'
import type { ReportEvidence } from './report.js'

type Category = Exclude<ValueLossArchiveInspectionCategory, 'unknown'>
const headings: readonly (readonly [Category, RegExp])[] = [
  ['expert-report-candidate', /^(?:(?:sigorta|hasar|kati|kesin|on) )?eksper(?:tiz)? raporu(?:\s|$)/u],
  ['application-letter', /^(?:arac )?deger kaybi (?:basvuru|talep) dilekcesi$/u],
  ['registration', /^(?:motorlu )?arac tescil belgesi$/u],
  ['power-of-attorney', /^vekaletname$/u],
  ['accident-report', /^(?:(?:maddi hasarli )?trafik )?kaza(?:si)? tespit tutanagi$/u],
  ['repair-invoice', /^(?:arac )?onarim faturasi$/u],
  ['tsb', /^(?:tsb|turkiye sigorta birligi) (?:arac )?kasko deger listesi$/u],
  ['market-comparable', /^(?:arac )?(?:rayic emsal ilan|emsal ilan kaniti)$/u],
  ['value-loss-report', /^(?:arac )?deger kaybi (?:hesaplama )?raporu$/u],
]

const sourceOf = ({ page, box, method }: ReportEvidence) => ({ page, box, method })
type Candidate = { category: Category; source: ReturnType<typeof sourceOf>; basis: 'heading' | 'expert-report-layout' | 'value-loss-report-layout' }

export function inspectArchiveDocument(text: readonly ReportEvidence[], hasVehicle: boolean) {
  const lines = text.filter(line => line.method !== 'regional-ocr' || (line.confidence ?? 0) >= 70)
    .map(line => ({ line, key: labelKey(line.text).replace(/[\s:]+$/u, '') }))
  const native = lines.filter(({ line }) => line.method === 'pdf-text')
  const candidates = new Map<Category, Candidate>()
  const hasInsuranceLayout = native.some(({ line, key }) => line.page <= 2
    && /^sigortali arac tescil belgesi bilgileri$/u.test(key))
  for (const { line, key } of lines) {
    const source = sourceOf(line)
    if (line.page === 1 && line.method === 'pdf-text' && line.box[1] <= 280 && hasInsuranceLayout) {
      if (key === 'motorlu arac sigortalari ekspertiz raporu'
        && native.some(item => item.line.page === 1 && /^eksper rapor no(?:\s|$)/u.test(item.key))) {
        candidates.set('expert-report-candidate', { category: 'expert-report-candidate', source, basis: 'expert-report-layout' })
        continue
      }
      if (key === 'deger kaybi ekspertiz raporu'
        && native.some(item => item.line.page === 1 && /^rapor(?:\s*\/\s*| )kayit tarihi(?:\s|$)/u.test(item.key))) {
        candidates.set('value-loss-report', { category: 'value-loss-report', source, basis: 'value-loss-report-layout' })
        continue
      }
    }
    if (line.box[1] > 160) continue
    const category = headings.find(([, pattern]) => pattern.test(key))?.[0]
    if (!category || (category === 'expert-report-candidate' && !hasVehicle) || candidates.has(category)) continue
    candidates.set(category, { category, source, basis: 'heading' })
  }
  if (candidates.size > 1) return { category: 'unknown', alternatives: [...candidates.values()] } as const
  const match = candidates.values().next().value
  if (match) return match

  const invoice = native.find(({ line, key }) => line.page === 1 && line.box[1] <= 160 && /^e[ -]?arsiv[ -]?fatura$/u.test(key))
  const invoiceFields = native.filter(({ line }) => line.page === 1).map(({ key }) => key)
  if (invoice && invoiceFields.some(key => /^fatura no(?:\s|$)/u.test(key))
    && invoiceFields.some(key => /^deger kaybi ekspertiz(?:\s|$)/u.test(key))) {
    return { category: 'unknown', source: sourceOf(invoice.line), basis: 'valuation-service-invoice' } as const
  }
  return { category: 'unknown' } as const
}
