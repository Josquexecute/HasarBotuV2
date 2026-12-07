import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { CaseResearchReportResult } from '@hasarbotu/contracts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApplicationResearchEvidence } from './ApplicationResearchEvidence'

beforeEach(() => vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => undefined))))
afterEach(() => vi.unstubAllGlobals())

it('waits for saved market candidates before starting another File Agent operation', async () => {
  let finish!: (response: Response) => void
  vi.mocked(fetch).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const report: CaseResearchReportResult = {
    sha256: 'a'.repeat(64), target: 'technical_pilot', accidentDate: '2026-10-26', accidentDateConflict: false,
    vehicles: [{ role: 'claimant', page: 2, selected: true }], pendingRegions: 0,
    fields: [
      { key: 'brand', value: 'Peugeot', page: 2 }, { key: 'model', value: '208', page: 2 },
      { key: 'type', value: '208 ACTIVE 1.2 PURETECH 82 ETG5 S&S FL', page: 2 },
      { key: 'modelYear', value: '2017', page: 2 }, { key: 'mileage', value: '155385', page: 2 },
      { key: 'engine', value: '1.2 PureTech', page: 2 }, { key: 'fuel', value: 'Benzin', page: 2 },
      { key: 'transmission', value: 'ETG5', page: 2 }, { key: 'body', value: 'Hatchback', page: 2 },
      { key: 'trim', value: 'Active', page: 2 },
    ],
  }
  render(<ApplicationResearchEvidence applicationId="application" entryId="report" report={report}
    canApprove view="market" listingUrl="" onListingUrl={vi.fn()} onPackage={vi.fn()} onDamage={vi.fn()} />)
  const verify = screen.getByRole('button', { name: 'KimBulur emsal adaylarını ara' })
  expect(verify).toBeDisabled()
  fireEvent.click(verify)
  expect(fetch).toHaveBeenCalledTimes(1)

  finish(Response.json({ items: [] }))
  await waitFor(() => expect(verify).toBeEnabled())
  fireEvent.click(verify)
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('opens the independent application’s Peugeot filters using the selected report profile', () => {
  const report: CaseResearchReportResult = {
    sha256: 'a'.repeat(64), target: 'technical_pilot', accidentDate: '2026-10-26', accidentDateConflict: false,
    vehicles: [{ role: 'claimant', page: 2, selected: true }], pendingRegions: 0,
    fields: [
      { key: 'brand', value: 'Peugeot', page: 2 }, { key: 'model', value: '208', page: 2 },
      { key: 'type', value: '208 ACTIVE 1.2 PURETECH 82 ETG5 S&S FL', page: 2 },
      { key: 'modelYear', value: '2017', page: 2 }, { key: 'mileage', value: '155385', page: 2 },
    ],
  }
  render(<ApplicationResearchEvidence applicationId="application" entryId="report" report={report}
    canApprove view="market" listingUrl="" onListingUrl={vi.fn()} onPackage={vi.fn()} onDamage={vi.fn()} />)
  expect(screen.getByRole('link', { name: 'Arabam’da ara' })).toHaveAttribute('href',
    'https://www.arabam.com/ikinci-el/otomobil/peugeot-208-1-2-puretech-active-benzin-yari-otomatik?minYear=2017&maxYear=2017&minkm=105385&maxkm=205385')
  expect(screen.getByRole('link', { name: 'Sahibinden’de ara' }).getAttribute('href')).toContain('Peugeot+208+Active+1.2+PureTech+ETG5')
  expect(screen.getByRole('link', { name: 'KimBulur’da ara' }).getAttribute('href')).toContain('km_min=105385&km_max=205385')
})

it('opens three saved detail links in one action while their original evidence is pending', async () => {
  const urls = ['45934900', '45957261', '42008874', '44478674'].map(id =>
    'https://www.arabam.com/ilan/sahibinden-satilik-peugeot-208/peugeot-208-etg5/' + id)
  vi.mocked(fetch).mockResolvedValue(Response.json({ items: urls.map((url, index) => ({
    url, assessment: 'technical-match', availability: 'active', group: 'priority',
    amountKurus: [72000000, 74000000, 74500000, 75000000][index], mileageKm: 140000,
    priceStatus: 'full', damageStatus: 'reported', vehicle: { brand: 'Peugeot', model: '208', trim: 'Active',
      engine: '1.2 PureTech', fuel: 'Benzin', transmission: 'ETG5', body: 'Hatchback', modelYear: 2017, damageHistory: 'Bir boyalı parça' },
  })) }))
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  try {
    const report: CaseResearchReportResult = {
      sha256: 'a'.repeat(64), target: 'technical_pilot', accidentDate: '2026-10-26', accidentDateConflict: false,
      vehicles: [{ role: 'claimant', page: 2, selected: true }], pendingRegions: 0,
      fields: [{ key: 'brand', value: 'Peugeot', page: 2 }, { key: 'model', value: '208', page: 2 },
        { key: 'type', value: '208 ACTIVE 1.2 PURETECH 82 ETG5 S&S FL', page: 2 },
        { key: 'modelYear', value: '2017', page: 2 }, { key: 'mileage', value: '155385', page: 2 }],
    }
    render(<ApplicationResearchEvidence applicationId="application" entryId="report" report={report}
      canApprove view="market" listingUrl="" onListingUrl={vi.fn()} onPackage={vi.fn()} onDamage={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Önerilen ilanları aç' }))
    expect(open.mock.calls.map(([url]) => url)).toEqual(urls.slice(1))
    expect(screen.getByText(/10\.000,00/u)).toBeVisible()
    expect(screen.getAllByText(/PNG kanıtı bekliyor/u)).toHaveLength(4)
    fireEvent.change(screen.getByRole('combobox', { name: '45957261 için yedekle değiştir' }), { target: { value: urls[0] } })
    expect(screen.getByText(/Yedek seçiminiz/u)).toBeVisible()
    open.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Önerilen ilanları aç' }))
    expect(open.mock.calls.map(([url]) => url)).toEqual([urls[0], ...urls.slice(2)])
    fireEvent.click(screen.getByRole('button', { name: 'İlk öneriye dön' }))
    expect(screen.getByText(/10\.000,00/u)).toBeVisible()
  } finally { open.mockRestore() }
})

it('prefills only the selected listing candidate and still requires original evidence and confirmation', () => {
  const profile = { brand: 'Toyota', model: 'Corolla', modelYear: '2022', trim: 'Dream', engine: '1.8 Hybrid',
    fuel: 'Hibrit', transmission: 'E-CVT', body: 'Sedan', mileage: '55000', type: 'COROLLA 1.8 HYBRID DREAM E-CVT' } as const
  const report: CaseResearchReportResult = {
    sha256: 'a'.repeat(64), target: 'technical_pilot', accidentDate: '2026-01-10', accidentDateConflict: false,
    vehicles: [{ role: 'victim', page: 2, selected: true }], pendingRegions: 0,
    fields: (Object.keys(profile) as (keyof typeof profile)[]).map(key => ({ key, value: profile[key], page: 2 })),
  }
  const props = { applicationId: 'application', entryId: 'report', report, canApprove: true, view: 'market' as const,
    onListingUrl: vi.fn(), onPackage: vi.fn(), onDamage: vi.fn() }
  const { rerender } = render(<ApplicationResearchEvidence {...props} listingUrl="https://www.kimbulur.com/ilan/toyota-corolla-2933418"
    listingCandidate={{ amountKurus: 182_500_050, mileageKm: 65_000 }} />)

  expect(screen.getByLabelText('İlan fiyatı (TL)')).toHaveValue('1825000,5')
  expect(screen.getByLabelText('İlan kilometresi')).toHaveValue('65000')
  expect(screen.getByLabelText('İlan · Donanım')).toHaveValue('')
  expect(screen.getByRole('button', { name: 'İlan kanıtını kaydet' })).toBeDisabled()

  rerender(<ApplicationResearchEvidence {...props} listingUrl="https://www.arabam.com/ilan/galeriden-satilik/toyota-corolla/46026560" />)
  expect(screen.getByLabelText('İlan fiyatı (TL)')).toHaveValue('')
  expect(screen.getByLabelText('İlan kilometresi')).toHaveValue('')
})
