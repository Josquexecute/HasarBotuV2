import { expect, it, vi } from 'vitest'
import { discoverPublicMarket } from '../src/documents/market-discovery.js'

it('does not send case or vehicle details in the request and returns only public candidates', async () => {
  const item = {
    url: 'https://www.kimbulur.com/ilan/2022-toyota-corolla-dream-2933418',
    title: '2022 Toyota Corolla Dream', price: { amount: 1000000, currency: 'TRY' },
    attributes: { yil: 2022, kilometre: '232.238 km' }, seller: { name: 'private data' },
  }
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ data: [item, item, {
    ...item, url: item.url + '?private=123',
  }] })))
  const result = await discoverPublicMarket({ brand: 'Toyota', model: 'Corolla', modelYear: 2022,
    mileageKm: 200_000, q: 'Dream', yakit: 'Hibrit', vites: 'Otomatik', kasa: 'Sedan' }, fetcher)
  const url = new URL(String(fetcher.mock.calls[0]?.[0]))
  expect(Object.fromEntries(url.searchParams)).toEqual({
    category: 'vasita/otomobil/toyota/corolla', yil_min: '2022', yil_max: '2022', sort: 'newest', per_page: '60',
    km_min: '100000', km_max: '300000', q: 'Dream', yakit: 'Hibrit', vites: 'Otomatik', kasa: 'Sedan',
  })
  expect(result.items).toEqual([expect.objectContaining({
    url: item.url, title: item.title, amountKurus: 100000000, mileageKm: 232238,
    availability: 'unknown', assessment: 'review', damageStatus: 'unknown',
  })])
  expect(result.items[0]).not.toHaveProperty('seller')
})
it('stops at a rate limit without retrying', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 429 }))
  expect(await discoverPublicMarket({ brand: 'Toyota', model: 'Corolla', modelYear: 2022 }, fetcher))
    .toEqual({ items: [], blocked: true, unavailable: true })
  expect(fetcher).toHaveBeenCalledOnce()
})
it('rejects stock-photo records and a structured year that contradicts the title', async () => {
  const item = {
    url: 'https://www.kimbulur.com/ilan/2022-toyota-corolla-dream-2933418',
    title: '2022 Toyota Corolla Dream', price: { amount: 1000000, currency: 'TRY' },
    attributes: { yil: 2022 },
  }
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ data: [
    { ...item, images: ['https://images.unsplash.com/photo-example'] },
    { ...item, url: item.url.replace('2933418', '2933419'), attributes: { yil: 2021 } },
  ] })))
  expect((await discoverPublicMarket({ brand: 'Toyota', model: 'Corolla', modelYear: 2022 }, fetcher)).items).toEqual([])
})

it('ranks exact technical hints inside each distance band and drops outside or inactive rows', async () => {
  const item = (id: number, km: number, trim: string, active = true) => ({
    url: 'https://www.kimbulur.com/ilan/corolla-' + (2900000 + id),
    title: 'Toyota Corolla 2022 ' + trim, is_active: active,
    price: { amount: 1000000, currency: 'TRY' }, attributes: { yil: 2022, km },
  })
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ data: [
    item(1231, 300000, 'Dream'), item(1232, 200100, 'Dream', false), item(1233, 249000, 'Dream'),
    item(1234, 200050, 'Flame'), item(1235, 250001, 'Dream'), item(1236, 300001, 'Dream'),
  ] })))
  const result = await discoverPublicMarket({ brand: 'Toyota', model: 'Corolla', modelYear: 2022,
    mileageKm: 200000, titleHints: ['Dream'] }, fetcher)
  expect(result.items.map(({ url }) => url.split('-').at(-1))).toEqual(['2901233', '2901234', '2901235', '2901231'])
  expect(new URL(String(fetcher.mock.calls[0]?.[0])).searchParams.has('q')).toBe(false)
})
