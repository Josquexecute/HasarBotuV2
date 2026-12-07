import { isIsoDay } from './normalize.js'
import { parseManualListingUrl } from '@hasarbotu/contracts'
export { parseListingUrl } from '@hasarbotu/contracts'

const attributes = ['brand', 'model', 'trim', 'engine', 'fuel', 'transmission', 'body'] as const
export type MarketVehicle = Record<typeof attributes[number], string> & {
  damageHistory: string
  modelYear: number
  mileageKm: number
}
export interface MarketObservation {
  url: string
  observedAt: string
  listingDate: string
  status: 'active' | 'removed' | 'restricted' | 'unavailable'
  priceKurus: number
  priceKind?: 'full' | 'down_payment' | 'deposit' | 'installment' | 'representative' | undefined
  reviewNote?: string | undefined
  vehicle: MarketVehicle
  evidenceSha256: string
  sellerKey: string
  visualKey: string
  mode: 'operator'
  operatorConfirmed: boolean
}
export type MarketQuery = {
  vehicle: Omit<MarketVehicle, 'mileageKm'> & { mileageKm: number | null }
  asOf: string
  // Accepted in older caller payloads. Selection uses the fixed mileage bands.
  mileageToleranceKm?: number
} & ({ kind: 'current' } | { kind: 'historical'; accidentDay: string })

export const isSha256 = (value: string) => /^[a-f0-9]{64}$/u.test(value)
const day = 86_400_000
const normalize = (value: string) => value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleUpperCase('tr-TR')
const unknown = /^(?:-|—|bilinmiyor|belirsiz|yok|unknown|n\/a|diğer|diger)$/iu

export function isMarketVehicle(vehicle: MarketVehicle, year: number) {
  return vehicle && attributes.every(key => typeof vehicle[key] === 'string' && vehicle[key].trim().length > 0
    && vehicle[key].length <= 120 && !unknown.test(vehicle[key].trim()))
    && typeof vehicle.damageHistory === 'string' && vehicle.damageHistory.length <= 120
    && Number.isInteger(vehicle.modelYear) && vehicle.modelYear >= 1900 && vehicle.modelYear <= year + 1
    && Number.isSafeInteger(vehicle.mileageKm) && vehicle.mileageKm >= 0
}

export function instant(value: string) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value)
    && isIsoDay(value.slice(0, 10)) ? Date.parse(value) : NaN
}

function needsDamageReview(reference: MarketQuery['vehicle'], vehicle: MarketVehicle) {
  return [reference.damageHistory, vehicle.damageHistory].some(value => !value.trim() || unknown.test(value.trim()))
    || normalize(reference.damageHistory) !== normalize(vehicle.damageHistory)
}

export function assessMarketSuitability(
  reference: MarketQuery['vehicle'],
  item: Pick<MarketObservation, 'vehicle' | 'priceKind' | 'reviewNote'>,
) {
  if (attributes.some(key => normalize(reference[key]) !== normalize(item.vehicle[key]))
    || item.vehicle.modelYear !== reference.modelYear) return 'vehicle_mismatch'
  if (item.priceKind !== 'full') return 'price_unverified'
  if ((reference.mileageKm === null || Math.abs(item.vehicle.mileageKm - reference.mileageKm) > 100_000 || needsDamageReview(reference, item.vehicle))
    && (typeof item.reviewNote !== 'string' || item.reviewNote.trim().length < 10 || item.reviewNote.length > 500)) {
    return 'review_required'
  }
  return 'eligible'
}

type Reason = 'eligible' | 'source_invalid' | 'not_active' | 'stale' | 'vehicle_mismatch'
  | 'price_unverified' | 'review_required' | 'duplicate' | 'unconfirmed' | 'source_conflict' | 'superseded'

export function evaluateMarket(query: MarketQuery, observations: readonly MarketObservation[]) {
  if (query.kind === 'historical') return { status: 'review' as const, reason: 'historical_evidence_required' }
  const asOf = instant(query.asOf)
  if (!Number.isFinite(asOf) || !isMarketVehicle({ ...query.vehicle, mileageKm: query.vehicle.mileageKm === null ? 0 : query.vehicle.mileageKm }, Number(query.asOf.slice(0, 4)))
    || observations.length > 200) {
    return { status: 'review' as const, reason: 'invalid_query' }
  }
  const referenceMileage = query.vehicle.mileageKm
  const mileageComparison = referenceMileage === null ? 'unknown' as const : 'known' as const
  const distance = (item: MarketObservation) => referenceMileage === null ? 0 : Math.abs(item.vehicle.mileageKm - referenceMileage)
  const assessments = observations.map<{ index: number; key: string | undefined; time: number; reason: Reason }>((observation, index) => {
    const link = parseManualListingUrl(observation.url)
    const time = instant(observation.observedAt)
    const key = link && link.provider + ':' + link.id
    let reason: Reason
    if (!link || !Number.isFinite(time) || time > asOf) reason = 'source_invalid'
    else if (observation.status !== 'active') reason = 'not_active'
    else if (observation.mode !== 'operator' || observation.operatorConfirmed !== true
      || ![observation.evidenceSha256, observation.sellerKey, observation.visualKey].every(isSha256)) reason = 'unconfirmed'
    else if (!isIsoDay(observation.listingDate) || observation.listingDate > observation.observedAt.slice(0, 10)
      || asOf - time > 3 * day) reason = 'stale'
    else if (!Number.isSafeInteger(observation.priceKurus) || observation.priceKurus <= 0
      || !isMarketVehicle(observation.vehicle, Number(query.asOf.slice(0, 4)))) reason = 'source_invalid'
    else reason = assessMarketSuitability(query.vehicle, observation)
    return { index, key, time, reason }
  })
  for (const row of assessments) {
    if (row.reason !== 'eligible') continue
    const sameListing = assessments.filter(item => item.key === row.key && Number.isFinite(item.time) && item.time <= asOf)
    const original = observations[row.index]!
    if (sameListing.some(item => item.time > row.time)) row.reason = 'superseded'
    else if (sameListing.some(item => {
      if (item.index === row.index || item.time !== row.time) return false
      const other = observations[item.index]!
      return item.reason !== 'eligible' || other.evidenceSha256 !== original.evidenceSha256
        || other.priceKurus !== original.priceKurus || other.listingDate !== original.listingDate
        || other.sellerKey !== original.sellerKey || other.visualKey !== original.visualKey
        || other.priceKind !== original.priceKind || other.reviewNote !== original.reviewNote
        || other.vehicle.mileageKm !== original.vehicle.mileageKm
        || other.vehicle.damageHistory !== original.vehicle.damageHistory
    })) row.reason = 'source_conflict'
  }
  const ordered = assessments.filter(row => row.reason === 'eligible').sort((a, b) =>
    distance(observations[a.index]!) - distance(observations[b.index]!)
    || Number(needsDamageReview(query.vehicle, observations[a.index]!.vehicle)) - Number(needsDamageReview(query.vehicle, observations[b.index]!.vehicle))
    || b.time - a.time || a.key!.localeCompare(b.key!) || a.index - b.index)
  const groups = ordered.map((_, index) => index)
  const root = (index: number): number => {
    while (groups[index] !== index) index = groups[index]!
    return index
  }
  const known = new Map<string, number>()
  for (const [index, row] of ordered.entries()) {
    const record = observations[row.index]!
    for (const key of ['url:' + row.key, 'seller:' + record.sellerKey, 'photo:' + record.visualKey,
      'capture:' + record.evidenceSha256]) {
      const previous = known.get(key)
      if (previous === undefined) known.set(key, index)
      else {
        const left = root(previous)
        const right = root(index)
        groups[Math.max(left, right)] = Math.min(left, right)
      }
    }
  }
  const distinct = ordered.filter((row, index) => {
    if (root(index) === index) return true
    row.reason = 'duplicate'
    return false
  })
  const market = distinct.map(row => observations[row.index]!)
  const available = { mileageComparison, eligibleCount: distinct.length, assessments: assessments.map(({ index, reason }) => ({ index, reason })) }
  if (distinct.length < 3) return { status: 'insufficient' as const, selected: market, ...available }
  const byPrice = [...market].sort((a, b) => a.priceKurus - b.priceKurus)
  const center = (byPrice[Math.floor((byPrice.length - 1) / 2)]!.priceKurus
    + byPrice[Math.floor(byPrice.length / 2)]!.priceKurus) / 2
  const pool = referenceMileage === null ? byPrice : [50_000, 100_000].map(limit => byPrice.filter(item => distance(item) <= limit))
    .find(items => items.length >= 3) ?? byPrice

  // Compare adjacent triples in price order using both spread and distance from the market median.
  const rank = (triple: MarketObservation[]): [number, number, number] => [
    triple[2]!.priceKurus - triple[0]!.priceKurus + Math.abs(triple[1]!.priceKurus - center),
    triple.filter(item => needsDamageReview(query.vehicle, item.vehicle)).length,
    triple.reduce((sum, item) => sum + distance(item), 0),
  ]
  const selected = pool.slice(0, -2).map((_, index) => pool.slice(index, index + 3)).sort((a, b) => {
    const [priceA, damageA, kmA] = rank(a)
    const [priceB, damageB, kmB] = rank(b)
    return priceA - priceB || damageA - damageB || kmA - kmB
  })[0]!
  const [minKurus, medianKurus, maxKurus] = selected.map(item => item.priceKurus) as [number, number, number]
  const average = (minKurus + medianKurus + maxKurus) / 3
  const spreadKurus = maxKurus - minKurus
  return { status: 'complete' as const, basis: 'current_asking_prices' as const, asOf: query.asOf,
    selected, medianKurus, statistics: { minKurus, maxKurus, averageKurus: Math.round(average),
      spreadKurus, spreadPercent: spreadKurus / average * 100 }, ...available }
}
