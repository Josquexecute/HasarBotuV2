import { parseManualListingUrl, type CaseResearchMarketApproval, type ValueLossMarketCandidate } from '@hasarbotu/contracts'

export type MarketCandidate = ValueLossMarketCandidate & {
  approval?: { capture: CaseResearchMarketApproval; observedAt: string }
  evidenceSha256?: string
}
type Vehicle = CaseResearchMarketApproval['vehicle']
type Reference = Omit<Vehicle, 'mileageKm'> & { mileageKm: number | null }
type Offer = { id: string; amount: number; distance: number; keys: string[]; eligible: boolean; observedAt: string }
type Triple = [Offer, Offer, Offer]

const identityFields = ['brand', 'model', 'trim', 'engine', 'fuel', 'transmission', 'body'] as const
const normalize = (value: string) => value.toLocaleLowerCase('tr-TR').normalize('NFD')
  .replace(/\p{M}/gu, '').replace(/ı/gu, 'i').replace(/[^a-z0-9]/gu, '')

function quantile(offers: Offer[], fraction: number) {
  const position = (offers.length - 1) * fraction
  const low = offers[Math.floor(position)]!.amount
  return low + (offers[Math.ceil(position)]!.amount - low) * (position % 1)
}

function stats([low, middle, high]: Triple) {
  const min = low.amount, median = middle.amount, max = high.amount
  const average = (min + median + max) / 3
  const spread = max - min
  return { min, median, max, average, spread, spreadPercent: 100 * spread / average }
}

function independent(offers: Offer[]) {
  const groups: { offer: Offer; keys: Set<string> }[] = []
  for (const offer of offers.sort((a, b) => Number(b.eligible) - Number(a.eligible)
    || b.observedAt.localeCompare(a.observedAt) || a.distance - b.distance || a.id.localeCompare(b.id))) {
    const matching = groups.filter(group => offer.keys.some(key => group.keys.has(key)))
    const [first, ...others] = matching
    if (!first) {
      groups.push({ offer, keys: new Set(offer.keys) })
      continue
    }
    for (const key of offer.keys) first.keys.add(key)
    for (const other of others) {
      for (const key of other.keys) first.keys.add(key)
      groups.splice(groups.indexOf(other), 1)
    }
  }
  return groups.map(group => group.offer).sort((a, b) => a.amount - b.amount || a.id.localeCompare(b.id))
}

export function recommendMarket(reference: Reference, items: readonly MarketCandidate[], manualIds?: readonly string[]) {
  const offers: Offer[] = []
  const mismatches: string[] = []
  const expectedIdentity = identityFields.map(key => [key, normalize(reference[key])] as const)
  for (const item of items) {
    const link = parseManualListingUrl(item.url)
    const approval = item.approval?.capture
    if (!link || item.assessment === 'excluded' || item.availability === 'removed' || item.availability === 'restricted'
      || (item.availability !== 'active' && !approval)) continue
    const vehicle = approval?.vehicle ?? item.vehicle
    if (!vehicle) continue
    if ((vehicle.modelYear && reference.modelYear && vehicle.modelYear !== reference.modelYear)
      || expectedIdentity.some(([key, expected]) => {
        const observed = normalize(vehicle[key] ?? '')
        return expected && observed && observed !== expected
      })) {
      mismatches.push(item.url)
      continue
    }
    if (!vehicle.modelYear || !reference.modelYear || !expectedIdentity.every(([key, expected]) => expected && normalize(vehicle[key] ?? ''))) continue
    const mileage = approval?.vehicle.mileageKm ?? item.mileageKm ?? vehicle.mileageKm
    const amount = approval?.priceKurus ?? item.amountKurus
    if (reference.mileageKm === null || mileage == null || !amount || !Number.isSafeInteger(amount)) continue
    const distance = Math.abs(mileage - reference.mileageKm)
    if (!Number.isFinite(distance) || distance > 100_000) continue
    const comparedDamage = normalize(vehicle.damageHistory ?? '')
    const referenceDamage = normalize(reference.damageHistory)
    const damageReported = (approval || item.damageStatus === 'reported') && comparedDamage && (!referenceDamage || comparedDamage === referenceDamage)
    const reviewed = Boolean(approval?.reviewNote)
    const eligible = approval
      ? approval.priceKind === 'full' && (reviewed || Boolean(damageReported))
      : item.assessment === 'technical-match' && item.priceStatus === 'full' && Boolean(damageReported)
    const keys = [`listing:${link.provider}:${link.id}`]
    if (approval) keys.push('seller:' + approval.sellerKey, 'photo:' + approval.visualKey)
    if (item.evidenceSha256) keys.push('capture:' + item.evidenceSha256)
    offers.push({ id: item.url, amount, distance, keys, eligible, observedAt: item.approval?.observedAt ?? item.observedAt ?? '' })
  }
  const distinct = independent(offers)
  const preliminaryPool = distinct.filter(offer => offer.distance <= 50_000)
  const preliminary = preliminaryPool.length ? { count: preliminaryPool.length, median: quantile(preliminaryPool, 0.5) } : undefined

  function withinBand(limit: number) {
    const candidates = distinct.filter(offer => offer.eligible && offer.distance <= limit)
    // With five prices, each quartile can be estimated using observations on its side of the median.
    const weakSample = candidates.length < 5
    const low = weakSample ? -Infinity : quantile(candidates, 0.25)
    const high = weakSample ? Infinity : quantile(candidates, 0.75)
    const outliers: string[] = []
    const pool = candidates.filter(({ amount, id }) => {
      if (weakSample || (amount >= low - 1.5 * (high - low) && amount <= high + 1.5 * (high - low))) return true
      outliers.push(id)
      return false
    })
    return { pool, weakSample, outliers, poolMedian: candidates.length ? quantile(candidates, 0.5) : undefined }
  }
  const priority = withinBand(50_000)
  const band = priority.pool.length >= 3 ? 50_000 : 100_000
  const { pool, weakSample, outliers, poolMedian } = band === 50_000 ? priority : withinBand(band)
  let automatic: Triple | undefined
  let bestExtended = Infinity, bestPrice = Infinity, bestDistance = Infinity
  if (poolMedian !== undefined) {
    for (const [index, low] of pool.entries()) {
      if (low.amount > poolMedian) break
      for (let j = index + 1; j < pool.length - 1; j++) {
        const middle = pool[j]!
        for (let k = j + 1; k < pool.length; k++) {
          const high = pool[k]!
          if (high.amount < poolMedian) continue
          const triple: Triple = [low, middle, high]
          const extended = triple.filter(offer => offer.distance > 50_000).length
          const { average, median, spread } = stats(triple)
          const price = (spread + Math.abs(median - poolMedian) + Math.abs(average - poolMedian)) / poolMedian
          const distance = low.distance + middle.distance + high.distance
          if (extended < bestExtended || (extended === bestExtended && (price < bestPrice || (price === bestPrice && distance < bestDistance)))) {
            automatic = triple
            bestExtended = extended
            bestPrice = price
            bestDistance = distance
          }
        }
      }
    }
  }

  function validSet(ids: readonly string[] | undefined): Triple | undefined {
    if (!ids || poolMedian === undefined) return
    const chosen = pool.filter(offer => ids.includes(offer.id))
    if (chosen.length === 3 && chosen[0]!.amount <= poolMedian && chosen[2]!.amount >= poolMedian) {
      return [chosen[0]!, chosen[1]!, chosen[2]!]
    }
  }
  const manual = validSet(manualIds)
  const selected = manual ?? automatic
  return {
    preliminary, band, poolMedian, weakSample, outliers, mismatches, eligibleCount: pool.length, manual: Boolean(manual),
    selected: selected && { items: selected, stats: stats(selected) },
    reserves: pool.filter(offer => !selected?.includes(offer)),
    replace(remove: string, add: string) {
      if (!selected?.some(offer => offer.id === remove)) return
      const replacement = validSet(selected.map(offer => offer.id === remove ? add : offer.id))
      return replacement && { items: replacement, stats: stats(replacement) }
    },
  }
}
