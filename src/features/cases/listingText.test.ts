import { expect, it } from 'vitest'
import { readListingText } from './listingText'

it('imports the Peugeot 208 variant and technical gearbox from labeled Arabam text', () => {
  expect(readListingText([
    'İlan No', '45934900', 'Fiyat: 720.000 TL', 'Marka', 'Peugeot', 'Seri', '208',
    'Model', '1.2 PureTech Active', 'Yıl', '2017', 'Kilometre', '145.000 KM',
    'Vites tipi', 'Yarı Otomatik', 'Yakıt tipi', 'Benzin', 'Kasa tipi', 'Hatchback/5', 'Şanzıman', 'ETG5',
  ].join('\n'))).toMatchObject({
    id: '45934900', price: '720.000 TL', model: '208', modelYear: '2017', mileage: '145.000 KM',
    engine: '1.2 PureTech', trim: 'Active', transmission: 'ETG5', fuel: 'Benzin', body: 'Hatchback',
  })
})

it('leaves a conflicting gearbox or trim for manual review', () => {
  const parsed = readListingText('Marka: Peugeot\nSeri: 208\nModel: 1.2 PureTech Active\nDonanım: Access\nŞanzıman: ETG5\nŞanzıman: EAT6\nVites tipi: Otomatik')
  expect(parsed).toMatchObject({ model: '208', engine: '1.2 PureTech' })
  expect(parsed.trim).toBeUndefined()
  expect(parsed.transmission).toBeUndefined()
})

it('imports labelled source fields and preserves the entire equipment name', () => {
  expect(readListingText('İlan No\n123456789\nFiyat: 1.825.000 TL\nKM\n65.000\nİlan Tarihi: 05 Aralık 2026\nModel Corolla\nMotor 1.8 Hybrid\nPaket Dream X-Pack\nYıl 2022')).toEqual({
    id: '123456789', price: '1.825.000 TL', mileage: '65.000', listingDate: '2026-12-05',
    model: 'Corolla', engine: '1.8 Hybrid', trim: 'Dream X-Pack', modelYear: '2022',
  })
})

it('ignores ambiguous repeated fields and prices without source labels', () => {
  expect(readListingText('1.825.000 TL\nKM: 65000\nKM: 60000\nİlan Tarihi: 31 Şubat 2026')).toEqual({})
})
