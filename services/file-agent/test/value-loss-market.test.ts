import { expect, it } from 'vitest'
import { evaluateMarket, parseListingUrl, type MarketObservation, type MarketVehicle } from '../src/value-loss-research/market.js'

const now = '2026-12-04T13:30:00Z'
const vehicle: MarketVehicle = {
  brand: 'Toyota', model: 'Corolla', modelYear: 2022, trim: 'Dream', engine: '1.8 122 HP',
  fuel: 'Hibrit', transmission: 'E-CVT', body: 'Sedan', mileageKm: 64000, damageHistory: 'Hasarsız',
}
const hex = (digit: string) => digit.repeat(64)
const candidate = (n: number): MarketObservation => ({
  url: 'https://www.arabam.com/ilan/arac/test/' + (46000000 + n), observedAt: now,
  listingDate: '2026-12-03', status: 'active', priceKind: 'full', priceKurus: 160000000 + n * 100000,
  vehicle: { ...vehicle, mileageKm: vehicle.mileageKm + n * 100 }, evidenceSha256: hex(String(n)),
  sellerKey: hex(String(9 - n)), visualKey: hex((n + 4).toString(16)), mode: 'operator', operatorConfirmed: true,
})

it('keeps only independent comparable active offers and withholds a figure below three', () => {
  const duplicate = { ...candidate(4), visualKey: candidate(1).visualKey }
  const mismatched = { ...candidate(5), vehicle: { ...vehicle, trim: 'Flame' } }
  const gone = { ...candidate(6), status: 'removed' as const }
  const stale = { ...candidate(7), observedAt: '2026-11-30T13:30:00Z', listingDate: '2026-09-01' }
  const result = evaluateMarket({ kind: 'current', vehicle, asOf: now, mileageToleranceKm: 5000 },
    [candidate(1), candidate(2), duplicate, mismatched, gone, stale])
  expect(result).toMatchObject({ status: 'insufficient', eligibleCount: 2 })
  if (result.status !== 'insufficient') throw new Error('expected insufficient market evidence')
  expect(result.assessments.map(item => item.reason)).toEqual([
    'eligible', 'eligible', 'duplicate', 'vehicle_mismatch', 'not_active', 'stale',
  ])
  expect(result).not.toHaveProperty('medianKurus')
})

it('ranks three eligible public asking prices and refuses a retrospective inference', () => {
  const options = { vehicle, asOf: now, mileageToleranceKm: 5000 }
  expect(evaluateMarket({ kind: 'current', ...options }, [candidate(3), candidate(1), candidate(2)]))
    .toMatchObject({ status: 'complete', medianKurus: 160200000, eligibleCount: 3 })
  expect(evaluateMarket({ kind: 'historical', accidentDay: '2026-01-10', ...options }, [candidate(1)]))
    .toMatchObject({ status: 'review', reason: 'historical_evidence_required' })
})

it('uses provider-specific detail links and rejects personal query parameters or unknown destinations', () => {
  expect(parseListingUrl(candidate(1).url)).toMatchObject({ provider: 'arabam', id: '46000001' })
  expect(parseListingUrl(candidate(1).url + '?customer=123')).toBeUndefined()
  expect(parseListingUrl('https://www.toyota.com.tr/ikinci-el/kategoriler/hibrit-araclar')).toBeUndefined()
  expect(parseListingUrl('https://www.arabam.com.example.org/ilan/x/46000001')).toBeUndefined()
})

it('keeps pending links and verified evidence across retries and detects tampering', async () => {
  const { createCanvas } = await import('@napi-rs/canvas')
  const { mkdtemp, readdir, rm, appendFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { addMarketLink, evaluateSavedMarket, saveMarketCapture } = await import('../src/value-loss-research/market-store.js')
  const directory = await mkdtemp(join(tmpdir(), 'hasar-market-'))
  const snapshot = (createCanvas(320, 160)).toBuffer('image/png')
  try {
    const observed = { ...candidate(1), observedAt: '2025-01-02T13:00:00Z', listingDate: '2025-01-01' }
    await addMarketLink(directory, observed.url)
    await expect(saveMarketCapture(directory, observed, Buffer.from('invalid'))).rejects.toThrow()
    expect(await readdir(directory)).toHaveLength(1)
    const saved = await saveMarketCapture(directory, observed, snapshot)
    expect((await saveMarketCapture(directory, observed, snapshot)).id).toBe(saved.id)
    expect(await readdir(directory)).toHaveLength(2)
    const query = { kind: 'current' as const, vehicle, asOf: observed.observedAt, mileageToleranceKm: 5000 }
    expect(await evaluateSavedMarket(directory, query)).toMatchObject({ status: 'insufficient', eligibleCount: 1 })
    await saveMarketCapture(directory, { ...observed, status: 'removed', observedAt: '2025-01-02T13:01:00Z' })
    expect(await evaluateSavedMarket(directory, { ...query, asOf: '2025-01-02T13:02:00Z' }))
      .toMatchObject({ status: 'insufficient', eligibleCount: 0 })
    await appendFile(join(directory, 'capture-' + saved.id + '.json'), ' ')
    expect(await evaluateSavedMarket(directory, query)).toMatchObject({ status: 'review', reason: 'market_store_integrity' })
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('cannot count two records bridged by a syndication match or accept simultaneous conflicting prices', () => {
  const options = { kind: 'current' as const, vehicle, asOf: now, mileageToleranceKm: 5000 }
  const bridge = { ...candidate(3), sellerKey: candidate(2).sellerKey, visualKey: candidate(1).visualKey }
  expect(evaluateMarket(options, [candidate(1), candidate(2), bridge])).toMatchObject({
    status: 'insufficient', eligibleCount: 1,
  })
  const first = candidate(1)
  expect(evaluateMarket(options, [first, { ...first, priceKurus: first.priceKurus + 1 }])).toMatchObject({
    status: 'insufficient', eligibleCount: 0, assessments: [{ reason: 'source_conflict' }, { reason: 'source_conflict' }],
  })
})

it('uses current verification, expands mileage and ranks representative full prices', () => {
  const observations = [
    { ...candidate(1), listingDate: '2026-07-01' },
    { ...candidate(2), vehicle: { ...vehicle, mileageKm: 114000, damageHistory: 'Bilinmiyor' },
      reviewNote: 'The listing leaves the damage fields empty; source photos were reviewed.' },
    { ...candidate(3), vehicle: { ...vehicle, mileageKm: 164000 } },
    { ...candidate(4), priceKurus: 250000000, vehicle: { ...vehicle, mileageKm: 135000 } },
    { ...candidate(5), priceKind: 'deposit' as const },
    { ...candidate(6), vehicle: { ...vehicle, mileageKm: 164001 } },
    { ...candidate(7), vehicle: { ...vehicle, damageHistory: 'Bilinmiyor' } },
  ]
  const result = evaluateMarket({ kind: 'current', vehicle, asOf: now, mileageToleranceKm: 5000 }, observations)
  expect(result).toMatchObject({ status: 'complete', medianKurus: 160200000, eligibleCount: 4,
    assessments: [{ reason: 'eligible' }, { reason: 'eligible' }, { reason: 'eligible' }, { reason: 'eligible' },
      { reason: 'price_unverified' }, { reason: 'review_required' }, { reason: 'review_required' }] })
})

it('keeps the priority band when three independent vehicles fit and requires explicit full-price evidence', () => {
  const far = { ...candidate(4), vehicle: { ...vehicle, mileageKm: 114001 }, priceKurus: candidate(2).priceKurus }
  const rejected = (['down_payment', 'deposit', 'installment', 'representative', undefined] as const)
    .map((priceKind, index) => ({ ...candidate(index + 5), priceKind }))
  const result = evaluateMarket({ kind: 'current', vehicle, asOf: now }, [
    candidate(1), candidate(2), candidate(3), far, ...rejected,
  ])
  expect(result).toMatchObject({
    status: 'complete', selected: [candidate(1), candidate(2), candidate(3)],
    statistics: { averageKurus: 160200000, minKurus: 160100000, maxKurus: 160300000, spreadKurus: 200000 },
  })
  if (result.status !== 'complete') throw new Error('expected complete market evidence')
  expect(result.assessments.slice(4).map(item => item.reason)).toEqual(rejected.map(() => 'price_unverified'))
})
it('evaluates three confirmed offers when reference mileage is unknown', () => {
  const observations = [candidate(1), candidate(2), candidate(3)].map(item => ({
    ...item, reviewNote: 'Kasa ve donanım kaynakla doğrulandı.',
  }))
  expect(evaluateMarket({ kind: 'current', vehicle: { ...vehicle, mileageKm: null }, asOf: now }, observations))
    .toMatchObject({ status: 'complete', mileageComparison: 'unknown' })
})

it('accepts a manually confirmed listing from a new host and rejects unsafe URLs', () => {
  const links = [
    'https://dealer.example.org/stock/passat-2014',
    'https://127.0.0.1/stock/2014',
    'https://dealer.example.org/stock/2014?token=private',
    'https://user@dealer.example.org/stock/2014',
  ]
  const result = evaluateMarket({ kind: 'current', vehicle, asOf: now }, links.map((url, index) => ({
    ...candidate(index + 1), url,
  })))
  expect(result).toMatchObject({ status: 'insufficient', eligibleCount: 1, assessments: [
    { reason: 'eligible' }, { reason: 'source_invalid' }, { reason: 'source_invalid' }, { reason: 'source_invalid' },
  ] })
})
