import { fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'
import { waitFor } from '@testing-library/react'
import { MarketCaptureForm } from './MarketCaptureForm'

it('only imports listing fields from matching user-supplied text', () => {
  const save = vi.fn()
  render(<MarketCaptureForm url="https://www.sahibinden.com/ilan/toyota-corolla-123456789/detay"
    vehicle={{ brand: 'Toyota', model: 'Corolla', trim: 'Dream', engine: '1.8 Hybrid', fuel: 'Hibrit',
      transmission: 'E-CVT', body: 'Sedan', damageHistory: '', modelYear: 2022, mileageKm: 55_000 }}
    onSave={save} disabled={false} />)
  const source = screen.getByLabelText('İlan sayfasından kopyalanan etiketli bilgiler')
  const trim = screen.getByLabelText('İlan · Donanım')
  expect(trim).toHaveValue('')
  fireEvent.change(source, { target: { value: 'İlan No: 111111111\nPaket: Dream X-Pack' } })
  fireEvent.click(screen.getByRole('button', { name: 'İlan bilgilerini aktar' }))
  expect(screen.getByRole('status')).toHaveTextContent('bağlantıyla eşleşmiyor')
  expect(trim).toHaveValue('')
  fireEvent.change(source, { target: { value: 'İlan No: 123456789\nPaket: Dream X-Pack\nFiyat: 1.825.000 TL\nKM: 65.000' } })
  fireEvent.click(screen.getByRole('button', { name: 'İlan bilgilerini aktar' }))
  expect(trim).toHaveValue('Dream X-Pack')
  expect(screen.getByLabelText('İlan fiyatı (TL)')).toHaveValue('1.825.000 TL')
  expect(screen.getByLabelText('İlan kilometresi')).toHaveValue('65.000')
  expect(screen.getByRole('button', { name: 'İlan kanıtını kaydet' })).toBeDisabled()
  expect(save).not.toHaveBeenCalled()
})

it('prefills the candidate and saves approval before adding an original PNG', async () => {
  const approve = vi.fn()
  const save = vi.fn()
  const url = 'https://www.arabam.com/ilan/sahibinden-satilik-peugeot-208/peugeot-208-etg5/45934900'
  const vehicle = { brand: 'Peugeot', model: '208', trim: 'Active', engine: '1.2 PureTech', fuel: 'Benzin',
    transmission: 'ETG5', body: 'Hatchback', damageHistory: 'Tramer tutarı bilinmiyor', modelYear: 2017, mileageKm: 145_000 }
  vi.stubGlobal('crypto', webcrypto)
  try {
    render(<MarketCaptureForm url={url} vehicle={{ ...vehicle, mileageKm: 155_385 }}
      candidate={{ url, vehicle, amountKurus: 72_000_000, listingDate: '2026-11-27' }}
      onApprove={approve} onSave={save} disabled={false} />)
    fireEvent.change(screen.getByLabelText('Satıcı takma kodu'), { target: { value: 'satıcı 1' } })
    fireEvent.change(screen.getByLabelText('Görsel takma kodu'), { target: { value: 'araç 1' } })
    fireEvent.change(screen.getByLabelText(/Emsal uygunluk gerekçesi/u), { target: { value: 'Tramer tutarı kaynakta bilinmiyor.' } })
    fireEvent.click(screen.getByRole('checkbox'))
    expect(screen.getByRole('button', { name: 'İlan kanıtını kaydet' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Emsal onayını kaydet' }))
    await waitFor(() => expect(approve).toHaveBeenCalledWith(expect.objectContaining({
      url, vehicle, priceKurus: 72_000_000, reviewNote: 'Tramer tutarı kaynakta bilinmiyor.',
    }), expect.any(Function)))
    expect(approve.mock.calls[0]?.[0]).not.toHaveProperty('screenshot')
    expect(save).not.toHaveBeenCalled()

    const input = screen.getByLabelText('PNG ekran kırpımı')
    const png = (size: number) => new File([new Uint8Array(size)], 'emsal.png', { type: 'image/png' })
    fireEvent.change(input, { target: { files: [png(630_001)] } })
    await screen.findByText('En fazla 630 KB boyutunda bir PNG kırpımı seçin.')
    fireEvent.change(input, { target: { files: [png(620_602)] } })
    await screen.findByText('Ekran kırpımı eklendi.')
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'İlan kanıtını kaydet' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1))
    expect(save.mock.calls[0]?.[0].screenshot).toHaveLength(827_472)
  } finally { vi.unstubAllGlobals() }
})
