import { describe, expect, it } from 'vitest'
import { recommendMarket, type MarketCandidate } from './marketRecommendation'

const profile = { brand: 'Peugeot', model: '208', modelYear: 2017, trim: 'Active', engine: '1.2 PureTech',
  fuel: 'Benzin', transmission: 'ETG5', body: 'Hatchback', mileageKm: 155385, damageHistory: '' }
const offer = (id: number, tl: number, changes: Partial<MarketCandidate> = {}): MarketCandidate => ({
  url: `https://www.arabam.com/ilan/sahibinden-satilik-peugeot-208/peugeot-208-etg5/${id}`,
  amountKurus: tl * 100, mileageKm: 140000, assessment: 'technical-match', availability: 'active',
  damageStatus: 'reported', priceStatus: 'full', vehicle: { ...profile, mileageKm: 140000, damageHistory: 'Bir boyalı parça' },
  ...changes,
})

describe('application comparable recommendations', () => {
  it('keeps the real Peugeot observations reviewable without treating their preliminary median as evidence', () => {
    const items = [offer(45934900, 720000, { damageStatus: 'unknown' }), offer(45957261, 835500, { damageStatus: 'conflict' }),
      offer(42008874, 845000, { damageStatus: 'conflict' }), offer(44478674, 655000, { assessment: 'review', damageStatus: 'unknown' }),
      offer(1347459113, 745000, { priceStatus: 'unknown' }), offer(44571161, 750000, { mileageKm: 85000, priceStatus: 'reported' })]
    const result = recommendMarket(profile, items)
    expect(result.preliminary).toMatchObject({ count: 5, median: 74500000 })
    expect(result.selected).toBeUndefined()
    expect(result.eligibleCount).toBe(0)
  })

  it('chooses a representative technical trio, ignores old priority flags, and allows only suitable replacements', () => {
    const items = [offer(45934900, 720000, { group: 'priority' }), offer(45957261, 835500, { group: 'priority' }),
      offer(42008874, 845000, { group: 'priority' }), offer(44478674, 740000), offer(1347459113, 745000), offer(44571161, 750000),
      offer(44823411, 746000, { vehicle: { ...profile, transmission: 'EAT6' } }),
      offer(45710173, 748000, { mileageKm: 85000 }), offer(44971810, 2000000)]
    const result = recommendMarket(profile, items)
    expect(result.selected?.stats).toMatchObject({ min: 74000000, median: 74500000, max: 75000000, average: 74500000, spread: 1000000 })
    expect(result.poolMedian).toBe(75000000)
    expect(result.outliers).toEqual([items[8]!.url])
    expect(result.mismatches).toContain(items[6]!.url)
    expect(result.replace(result.selected!.items[0]!.id, items[6]!.url)).toBeUndefined()
    expect(result.replace(result.selected!.items[0]!.id, items[7]!.url)).toBeUndefined()
    expect(result.replace(result.selected!.items[0]!.id, items[1]!.url)?.stats.max).toBe(83550000)
  })

  it('expands the band only when necessary and counts aliases and matching evidence once', () => {
    const first = offer(45934900, 720000, { evidenceSha256: 'a'.repeat(64) })
    const items = [first, { ...first, url: first.url + '?utm_source=test' }, offer(45957261, 725000, { evidenceSha256: first.evidenceSha256! }),
      offer(42008874, 740000), offer(44478674, 750000, { mileageKm: 85000 }),
      offer(44571161, 745000, { mileageKm: 45000 }), offer(44971810, 746000, { availability: 'removed' })]
    const result = recommendMarket(profile, items)
    expect(result).toMatchObject({ band: 100000, eligibleCount: 3, weakSample: true })
    expect(result.selected?.stats).toMatchObject({ min: 72000000, max: 75000000 })
  })

  it('uses manual confirmation without PNG and rejects subsequent removal and repeated seller evidence', () => {
    const approved = (item: MarketCandidate, seller: string, photo: string): MarketCandidate => ({
      url: item.url, approval: { observedAt: '2026-12-06T09:00:00Z', capture: {
        url: item.url, priceKind: 'full', priceKurus: item.amountKurus!, listingDate: '2026-12-01',
        confirmed: true, vehicle: { ...profile, mileageKm: 140000, damageHistory: 'Bir boyalı parça' },
        reviewNote: 'Araç ve hasar kapsamı kaynaktan incelendi.', sellerKey: seller.repeat(64), visualKey: photo.repeat(64),
      } },
    })
    const a = approved(offer(45934900, 720000), 'a', 'b')
    const b = approved(offer(45957261, 725000), 'c', 'd')
    const c = approved(offer(42008874, 740000), 'e', 'f')
    const duplicate = approved(offer(44478674, 728000), 'c', '7')
    expect(recommendMarket(profile, [a, b, c, duplicate]).eligibleCount).toBe(3)
    expect(recommendMarket(profile, [a, b, c]).selected?.items).toHaveLength(3)
    expect(recommendMarket(profile, [a, b, { ...c, availability: 'removed' }]).selected).toBeUndefined()
  })
})
