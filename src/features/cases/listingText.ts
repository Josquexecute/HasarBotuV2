import { caseResearchMarketCapture } from '@hasarbotu/contracts'

const fields = {
  id: ['ilan no', 'ilan numarası'], price: ['fiyat', 'ilan fiyatı'], mileage: ['km', 'kilometre'],
  listingDate: ['ilan tarihi'], modelYear: ['yıl', 'model yılı'],
  brand: ['marka'], series: ['seri'], model: ['model'], trim: ['paket', 'donanım'], engine: ['motor', 'motor tipi'],
  fuel: ['yakıt', 'yakıt tipi'], transmission: ['şanzıman'], gearType: ['vites', 'vites tipi'],
  body: ['kasa tipi', 'kasa'], damageHistory: ['hasar geçmişi'],
} as const

const months = 'ocak şubat mart nisan mayıs haziran temmuz ağustos eylül ekim kasım aralık'.split(' ')
function listingDate(value: string) {
  const local = /^(\d{1,2})(?:[./]|\s+)([\p{L}]+|\d{1,2})(?:[./]|\s+)(\d{4})$/u.exec(value.toLocaleLowerCase('tr-TR'))
  const month = local ? (/^\d+$/u.test(local[2]!) ? Number(local[2]) : months.indexOf(local[2]!) + 1) : 0
  const date = local ? [local[3], String(month).padStart(2, '0'), local[1]!.padStart(2, '0')].join('-') : value
  return caseResearchMarketCapture.shape.listingDate.safeParse(date).data
}

export function readListingText(text: string) {
  const labels = Object.entries(fields).flatMap(([field, names]) => names.map(name => ({ field: field as keyof typeof fields, name })))
    .sort((left, right) => right.name.length - left.name.length)
  const lines = text.slice(0, 12_000).normalize('NFC').split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
  const values = new Map<keyof typeof fields, Set<string>>()
  const match = (line: string) => {
    const lower = line.toLocaleLowerCase('tr-TR')
    return labels.find(({ name }) => lower === name || lower.startsWith(name + ':') || lower.startsWith(name + ' ') || lower.startsWith(name + '\t'))
  }
  for (const [index, line] of lines.entries()) {
    const label = match(line)
    if (!label) continue
    const tail = line.slice(label.name.length).replace(/^\s*:\s*/u, '').trim()
    const next = lines[index + 1]
    const value = tail || (next && !match(next) ? next : '')
    if (!value) continue
    const seen = values.get(label.field) ?? new Set<string>()
    seen.add(value)
    values.set(label.field, seen)
  }
  const parsed: Partial<Record<keyof typeof fields, string>> = {}
  for (const [field, candidates] of values) {
    if (candidates.size !== 1) continue
    const [value] = candidates
    if (!value || value.length > 120) continue
    if (field === 'id' && !/^\d{5,}$/u.test(value)) continue
    if (field === 'modelYear' && !/^\d{4}$/u.test(value)) continue
    const result = field === 'listingDate' ? listingDate(value) : value
    if (result) parsed[field] = result
  }
  const { series, gearType, ...listing } = parsed
  if (!values.has('transmission') && gearType) listing.transmission = gearType
  if (listing.transmission && gearType && values.has('transmission')
    && !/^(?:yarı )?otomatik$/iu.test(gearType)
    && gearType.toLocaleLowerCase('tr-TR') !== listing.transmission.toLocaleLowerCase('tr-TR')) {
    delete listing.transmission
  }
  if (listing.brand?.toLocaleLowerCase('tr-TR') === 'peugeot' && series === '208'
    && /^1[.,]2 puretech active$/iu.test(listing.model ?? '')) {
    listing.model = series
    if (!values.has('engine')) listing.engine = '1.2 PureTech'
    else if (!/^1[.,]2 puretech$/iu.test(listing.engine ?? '')) delete listing.engine
    if (!values.has('trim')) listing.trim = 'Active'
    else if (!/^active$/iu.test(listing.trim ?? '')) delete listing.trim
    if (/^hatchback\/[35]$/iu.test(listing.body ?? '')) listing.body = 'Hatchback'
  }
  return listing
}
