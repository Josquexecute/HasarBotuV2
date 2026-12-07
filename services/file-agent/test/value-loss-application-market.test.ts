import { expect, it } from 'vitest'
import { applicationMarket } from '../src/value-loss-research/application-market.js'
import { assessMarketSuitability } from '../src/value-loss-research/market.js'

const url = 'https://www.arabam.com/ilan/sahibinden-satilik-peugeot-208/peugeot-208-etg5/45934900'
const binding = { entryId: '4e02f004-b91c-4297-b840-c39c65710172', reportSha256: 'a'.repeat(64), vehicleIndex: 1 }
const vehicle = { brand: 'Peugeot', model: '208', trim: 'Active', engine: '1.2 PureTech', fuel: 'Benzin',
  transmission: 'ETG5', body: 'Hatchback', modelYear: 2017, mileageKm: 145_000, damageHistory: '' }
const capture = { url, vehicle, listingDate: '2026-11-27', priceKurus: 72_000_000, confirmed: true as const,
  priceKind: 'full' as const, sellerKey: 'a'.repeat(64), visualKey: 'b'.repeat(64),
  reviewNote: 'Kaput değişimi değerlendirildi, Tramer tutarı kaynakta bilinmiyor.' }

it('persists discovery and reasoned approval without a PNG, scoped to the verified report and vehicle', async () => {
  const files = new Map<string, Buffer>()
  const disk = {
    list: async () => [...files.keys()], read: async (name: string) => files.get(name)!,
    save: async (name: string, bytes: Buffer) => { files.set(name, bytes) },
  }
  const discoveredAt = '2026-12-06T05:00:00Z'
  const candidate = { url, availability: 'active' as const, assessment: 'technical-match' as const, damageStatus: 'unknown' as const }
  await applicationMarket(binding, disk).saveCandidates([candidate], discoveredAt)
  expect(await applicationMarket(binding, disk).list()).toEqual([{ ...candidate, observedAt: discoveredAt }])
  expect(await applicationMarket({ ...binding, vehicleIndex: 0 }, disk).list()).toEqual([])
  const approval = { capture, operator: binding.entryId, observedAt: '2026-12-06T05:02:00Z' }
  await applicationMarket(binding, disk).approve(approval)
  const [saved] = await applicationMarket(binding, disk).list()
  expect(saved).toMatchObject({ damageStatus: 'unknown', approval })
  expect(saved?.approval?.capture).not.toHaveProperty('screenshot')
  await applicationMarket(binding, disk).saveCandidates([{ ...candidate, availability: 'removed' }], '2026-12-06T06:00:00Z')
  expect((await applicationMarket(binding, disk).list())[0]).not.toHaveProperty('approval')
})

it('routes unknown damage to review and keeps mismatched transmissions ineligible after review', () => {
  const reference = { ...vehicle, mileageKm: 155_385 }
  const withoutReview = { ...capture, reviewNote: undefined }
  expect(assessMarketSuitability(reference, withoutReview)).toBe('review_required')
  expect(assessMarketSuitability(reference, capture)).toBe('eligible')
  expect(assessMarketSuitability(reference, { ...capture, vehicle: { ...vehicle, transmission: 'EAT6' } })).toBe('vehicle_mismatch')
})
