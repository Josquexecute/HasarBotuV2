import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { CaseResearchReportResult } from '@hasarbotu/contracts'
import { ValueLossResearch } from './ValueLossResearch'
import type { ValueLossResearchPort } from './valueLossResearchApi'

const report: CaseResearchReportResult = {
  sha256: 'a'.repeat(64), target: 'review', accidentDate: '2026-01-10', accidentDateConflict: false, pendingRegions: 0,
  vehicles: [{ role: 'victim', page: 2, selected: false }], fields: [],
}

function fixtures() {
  const browse = vi.fn<typeof import('./caseFileApi').browseCaseFiles>().mockResolvedValue({
    kind: 'listed', rootName: 'Vaka', locationVersion: 8,
    entries: [{ kind: 'file', name: 'Eksper.pdf', size: 1000, modifiedAt: null }],
  })
  const port: ValueLossResearchPort = {
    report: vi.fn().mockResolvedValueOnce(report).mockResolvedValueOnce({ ...report, target: 'matched',
      fields: [{ key: 'brand', value: 'Toyota', page: 2 }, { key: 'type', value: 'COROLLA DREAM', page: 2 },
        { key: 'modelYear', value: '2022', page: 2 }], vehicles: [{ role: 'victim', page: 2, selected: true }] }),
    evidence: vi.fn(), save: vi.fn(),
  }
  return { browse, port }
}

it('reads an existing case PDF and requires an explicit vehicle check before applying fields', async () => {
  const { browse, port } = fixtures()
  const onApply = vi.fn(() => true)
  render(<ValueLossResearch caseId="test-case" plate="06AAA123" caseDate="2026-01-10" browse={browse} port={port} onApply={onApply} />)
  fireEvent.click(screen.getByRole('button', { name: 'Dosyadan eksper raporu seç' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Eksper.pdf' }))
  expect(await screen.findByText('Talep konusu araç için doğrulama gerekiyor.')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Doğrulanan bilgileri hesaba al' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '06AAA123 plakalı dosya aracını doğrula' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Doğrulanan bilgileri hesaba al' }))
  expect(port.report).toHaveBeenLastCalledWith('test-case', { path: ['Eksper.pdf'], version: 8, confirmCaseVehicle: true }, expect.any(AbortSignal))
  expect(onApply).toHaveBeenCalledOnce()
  expect(screen.getByText('Doğrulanan bilgiler boş hesap alanlarına aktarıldı.')).toBeVisible()
})

it('keeps a conflicting accident date out of the calculator flow', async () => {
  const { browse, port } = fixtures()
  const onApply = vi.fn(() => true)
  render(<ValueLossResearch caseId="date-case" plate="06AAA123" caseDate="2026-01-11" browse={browse} port={port} onApply={onApply} />)
  fireEvent.click(screen.getByRole('button', { name: 'Dosyadan eksper raporu seç' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Eksper.pdf' }))
  await waitFor(() => expect(screen.getByText('Rapordaki kaza tarihi dosyayla çelişiyor.')).toBeVisible())
  expect(screen.queryByRole('button', { name: /dosya aracını doğrula/u })).not.toBeInTheDocument()
  expect(onApply).not.toHaveBeenCalled()
})

it('runs discovery and both TSB steps from one action, keeping current TSB on a historical timeout', async () => {
  const { SessionContext } = await import('../../app/sessionContext')
  const { browse, port } = fixtures()
  const stamp = new Date().toISOString()
  const capture = vi.fn().mockResolvedValueOnce({
    status: 'captured', capture: {
      observedAt: stamp, vehicle: { brand: 'Volkswagen', modelYear: 2022, type: 'COROLLA DREAM', code: '144-1282' },
      amountKurus: 172140700, url: 'https://www.tsb.org.tr/content/InsuranceExcelFiles/202611R3.xlsx',
      period: { kind: 'current' }, screenshot: 'AA==',
    },
  }).mockResolvedValueOnce({ status: 'timeout' })
  vi.stubGlobal('hasarbotuTsbResearch', { capture, cancel: vi.fn() })
  const saveTsb = vi.fn().mockResolvedValue({ status: 'verified', amountKurus: 172140700 })
  const discover = vi.fn().mockResolvedValue([])
  browse.mockResolvedValue({
    kind: 'listed', rootName: 'Vaka', locationVersion: 8,
    entries: [{ kind: 'directory', name: 'Araştırma Kanıtları' }, { kind: 'file', name: 'Eksper.pdf', size: 1000, modifiedAt: null }],
  })
  try {
    render(<SessionContext.Provider value={{ user: { id: 'test', organizationId: 'test', roles: ['admin'] } } as unknown as import('../../app/sessionContext').SessionContextValue}>
      <ValueLossResearch caseId="tsb-case" plate="06AAA123" caseDate="2026-01-10" browse={browse} port={{ ...port, saveTsb, discover }} onApply={() => true} />
    </SessionContext.Provider>)
    fireEvent.click(screen.getByRole('button', { name: 'Dosyadan eksper raporu seç' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Eksper.pdf' }))
    fireEvent.click(await screen.findByRole('button', { name: '06AAA123 plakalı dosya aracını doğrula' }))
    fireEvent.click(await screen.findByText('TSB ve rayiç araştırması'))
    fireEvent.change(screen.getByLabelText('TSB araç kodu'), { target: { value: '144-1282' } })
    fireEvent.change(screen.getByLabelText('TSB tam tip adı'), { target: { value: 'COROLLA DREAM' } })
    fireEvent.change(screen.getByLabelText('Model yılı'), { target: { value: '2022' } })
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'Corolla' } })
    fireEvent.click(screen.getByRole('button', { name: 'Kanıt klasörünü seç' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Araştırma Kanıtları' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Bu klasörü seç' }))
    const latest = screen.getByRole('button', { name: 'Güncel TSB sorgula' })
    fireEvent.click(screen.getByRole('button', { name: 'Araştırmayı Başlat' }))
    expect(await screen.findByText(/Kaydedildi ·/u)).toBeVisible()
    expect(latest).toBeDisabled()
    const history = screen.getByRole('button', { name: 'Kaza günü TSB sorgula' })
    expect(await screen.findByText('Zaman aşımı.')).toBeVisible()
    expect(await screen.findByText('Bu aramada ilan adayı bulunamadı.')).toBeVisible()
    expect(latest).toBeDisabled()
    expect(history).toBeEnabled()
    expect(saveTsb).toHaveBeenCalledOnce()
    expect(discover).toHaveBeenCalledExactlyOnceWith('tsb-case', { brand: 'Toyota', model: 'Corolla', modelYear: 2022 }, expect.any(AbortSignal))
    expect(capture.mock.calls[1]?.[1].period).toEqual({ kind: 'historical', day: '2026-01-10' })

    for (const [label, value] of Object.entries({
      Donanım: 'Dream', Motor: '1.8', Yakıt: 'Hibrit', Şanzıman: 'Otomatik', 'Kasa tipi': 'Sedan',
    })) fireEvent.change(screen.getByLabelText(label), { target: { value } })
    vi.mocked(port.evidence).mockResolvedValue({
      currentTsb: { status: 'verified', amountKurus: 172140700 },
      historicalTsb: { status: 'verified', amountKurus: 165000000 },
      market: { status: 'insufficient', count: 0 },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Kanıt klasörünü seç' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Araştırma Kanıtları' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Bu klasörü seç' }))
    fireEvent.click(screen.getByRole('button', { name: 'Araştırmayı Başlat' }))
    await waitFor(() => expect(screen.getAllByText(/Klasörden alındı ·/u)).toHaveLength(2))
    expect(capture).toHaveBeenCalledTimes(2)
  } finally { vi.unstubAllGlobals() }
})

it('switches to the operator browser after a restriction and saves only a confirmed official source', async () => {
  const { SessionContext } = await import('../../app/sessionContext')
  const { browse, port } = fixtures()
  const capture = vi.fn().mockResolvedValue({ status: 'restricted', httpStatus: 403 })
  const saveTsb = vi.fn().mockResolvedValue({ status: 'verified', amountKurus: 172140700 })
  vi.stubGlobal('hasarbotuTsbResearch', { capture, cancel: vi.fn() })
  browse.mockResolvedValue({ kind: 'listed', rootName: 'Vaka', locationVersion: 8, entries: [
    { kind: 'directory', name: 'Kanıt' }, { kind: 'file', name: 'Eksper.pdf', size: 1000, modifiedAt: null },
  ] })
  try {
    render(<SessionContext.Provider value={{ user: { id: 'operator', organizationId: 'org', roles: ['admin'] } } as unknown as import('../../app/sessionContext').SessionContextValue}>
      <ValueLossResearch caseId="browser-research" plate="06AAA123" caseDate="2026-01-10" browse={browse} port={{ ...port, saveTsb }} onApply={() => true} />
    </SessionContext.Provider>)
    fireEvent.click(screen.getByRole('button', { name: 'Dosyadan eksper raporu seç' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Eksper.pdf' }))
    fireEvent.click(await screen.findByRole('button', { name: '06AAA123 plakalı dosya aracını doğrula' }))
    fireEvent.click(await screen.findByText('TSB ve rayiç araştırması'))
    fireEvent.change(screen.getByLabelText('TSB araç kodu'), { target: { value: '144-1282' } })
    fireEvent.change(screen.getByLabelText('TSB tam tip adı'), { target: { value: 'COROLLA DREAM' } })
    fireEvent.change(screen.getByLabelText('Model yılı'), { target: { value: '2022' } })
    fireEvent.click(screen.getByRole('button', { name: 'Kanıt klasörünü seç' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Kanıt' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Bu klasörü seç' }))
    fireEvent.click(screen.getByRole('button', { name: 'Güncel TSB sorgula' }))
    expect(await screen.findByRole('link', { name: 'Resmî TSB sayfasını aç' })).toHaveAttribute('href', 'https://www.tsb.org.tr/tr/kasko-deger-listesi')
    expect(screen.queryByRole('button', { name: 'Güncel TSB sorgula' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('TSB PNG ekran kırpımı'), { target: { files: [new File(['fake header'], 'proof.png', { type: 'image/png' })] } })
    await screen.findByText('TSB görüntüsü eklendi.')
    fireEvent.change(screen.getByLabelText('TSB Excel bağlantısı'), { target: { value: 'https://example.test/c.xlsx' } })
    fireEvent.change(screen.getByLabelText('Ekrandaki kasko bedeli (TL)'), { target: { value: '1.721.407,00' } })
    const confirm = screen.getByRole('checkbox', { name: /TSB ekranındaki araç/u })
    fireEvent.click(confirm)
    fireEvent.click(screen.getByRole('button', { name: 'TSB kanıtını doğrula ve kaydet' }))
    expect(await screen.findByText('Resmî TSB Excel bağlantısı gerekiyor.')).toBeVisible()
    expect(saveTsb).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('TSB Excel bağlantısı'), { target: { value: 'https://www.tsb.org.tr/content/InsuranceExcelFiles/202611R3.xlsx' } })
    fireEvent.click(confirm)
    fireEvent.click(screen.getByRole('button', { name: 'TSB kanıtını doğrula ve kaydet' }))
    await waitFor(() => expect(saveTsb).toHaveBeenCalledWith('browser-research', expect.objectContaining({
      path: ['Kanıt'], capture: expect.objectContaining({ channel: 'operator-browser', amountKurus: 172140700 }),
    }), expect.any(AbortSignal)))
    expect(capture).toHaveBeenCalledOnce()
  } finally { vi.unstubAllGlobals() }
})

it('offers human-opened searches from vehicle fields using fixed provider destinations', async () => {
  const { browse, port } = fixtures()
  render(<ValueLossResearch caseId="search-case" plate="06AAA123" caseDate="2026-01-10" browse={browse} port={port} onApply={() => true} />)
  fireEvent.click(screen.getByRole('button', { name: 'Dosyadan eksper raporu seç' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Eksper.pdf' }))
  fireEvent.click(await screen.findByRole('button', { name: '06AAA123 plakalı dosya aracını doğrula' }))
  fireEvent.click(await screen.findByText('TSB ve rayiç araştırması'))
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'Corolla' } })
  expect(screen.getByRole('link', { name: 'Arabam’da Toyota Corolla ara' })).toHaveAttribute('href', 'https://www.arabam.com/ikinci-el/otomobil/toyota-corolla?minYear=2022&maxYear=2022')
  expect(screen.getByRole('link', { name: 'KimBulur’da Toyota Corolla ara' })).toHaveAttribute('href', expect.stringMatching(/^https:\/\/www\.kimbulur\.com\/vasita\/otomobil\/toyota\/corolla\?yil_min=2022&yil_max=2022/u))
  expect(screen.getByRole('link', { name: 'Sahibinden’de Toyota Corolla ara' })).toHaveAttribute('href', 'https://www.sahibinden.com/otomobil?a5_min=2022&a5_max=2022&query_text=Toyota+Corolla')
  fireEvent.change(screen.getByLabelText('Kilometre'), { target: { value: '55000' } })
  expect(screen.getByRole('link', { name: 'Arabam’da Toyota Corolla ara' })).toHaveAttribute('href', expect.stringContaining('minkm=5000&maxkm=105000'))
  expect(screen.getByRole('link', { name: 'Sahibinden’de ±100.000 km ara' })).toHaveAttribute('href', expect.stringContaining('a4_min=0&a4_max=155000'))
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: '../06AAA123?redirect=example.com' } })
  expect(screen.queryByRole('link', { name: /Arabam’da/u })).not.toBeInTheDocument()
})

it('keeps Peugeot 208 Active ETG5 in the matched trim and fuel search without excluding listings labeled automatic', async () => {
  const { browse, port } = fixtures()
  vi.mocked(port.report).mockReset()
    .mockResolvedValueOnce(report)
    .mockResolvedValueOnce({ ...report, target: 'matched', fields: [
      { key: 'brand', value: 'Peugeot', page: 2 },
      { key: 'type', value: '208 ACTIVE 1.2 PURETECH 82 ETG5 S&S FL', page: 2 },
      { key: 'modelYear', value: '2017', page: 2 },
      { key: 'mileage', value: '155385', page: 2 },
    ] })
  render(<ValueLossResearch caseId="search-peugeot" plate="06AAA123" caseDate="2026-01-10" browse={browse} port={port} onApply={() => true} />)
  fireEvent.click(screen.getByRole('button', { name: 'Dosyadan eksper raporu seç' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Eksper.pdf' }))
  fireEvent.click(await screen.findByRole('button', { name: '06AAA123 plakalı dosya aracını doğrula' }))
  fireEvent.click(await screen.findByText('TSB ve rayiç araştırması'))
  fireEvent.change(screen.getByLabelText('Model'), { target: { value: '208' } })
  expect(screen.getByRole('link', { name: 'Arabam’da Peugeot 208 ara' })).toHaveAttribute('href',
    'https://www.arabam.com/ikinci-el/otomobil/peugeot-208-1-2-puretech-active-benzin?minYear=2017&maxYear=2017&minkm=105385&maxkm=205385')
  expect(screen.getByRole('link', { name: 'Sahibinden’de Peugeot 208 ara' }).getAttribute('href')).toContain('Peugeot+208+Active+1.2+PureTech+ETG5')
})

it('files partial evidence after a source-backed operator selection with unknown mileage', async () => {
  const { SessionContext } = await import('../../app/sessionContext')
  const { browse } = fixtures()
  browse.mockResolvedValue({ kind: 'listed', rootName: 'Vaka', locationVersion: 8, entries: [
    { kind: 'directory', name: 'Kanıt' }, { kind: 'file', name: 'Eksper.pdf', size: 1000, modifiedAt: null },
  ] })
  const operatorRecord = 'Talep-Araci-' + 'b'.repeat(64) + '.json'
  const port: ValueLossResearchPort = {
    report: vi.fn().mockResolvedValueOnce(report).mockResolvedValueOnce({ ...report, target: 'operator_confirmed', operatorRecord }),
    evidence: vi.fn().mockResolvedValue({ currentTsb: { status: 'verified', amountKurus: 100 },
      historicalTsb: { status: 'review' }, market: { status: 'insufficient', count: 1, mileageComparison: 'unknown' } }),
    save: vi.fn().mockResolvedValue('Deger-Kaybi-Arastirma-Kismi-test.zip'),
  }
  render(<SessionContext.Provider value={{ user: { id: 'operator', organizationId: 'org', roles: ['admin'] } } as unknown as import('../../app/sessionContext').SessionContextValue}>
    <ValueLossResearch caseId="partial-case" plate="06AAA123" caseDate="2026-01-10" browse={browse} port={port} onApply={() => true} />
  </SessionContext.Provider>)
  fireEvent.click(screen.getByRole('button', { name: 'Dosyadan eksper raporu seç' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Eksper.pdf' }))
  fireEvent.change(await screen.findByLabelText('Talep konusu araç'), { target: { value: '0' } })
  fireEvent.click(screen.getByRole('button', { name: 'Seçimi doğrula ve beyanı kaydet' }))
  expect(await screen.findByText('Talep aracı operatör beyanıyla doğrulandı.')).toBeVisible()
  expect(port.report).toHaveBeenLastCalledWith('partial-case', expect.objectContaining({
    confirmCaseVehicle: false, operatorSelection: { vehicleIndex: 0, reportSha256: report.sha256, confirmed: true },
  }), expect.any(AbortSignal))
  fireEvent.click(await screen.findByText('TSB ve rayiç araştırması'))
  for (const [label, value] of Object.entries({
    Marka: 'Volkswagen', Model: 'Passat', 'Model yılı': '2014', Donanım: 'Comfortline', Motor: '1.4 TSI',
    Yakıt: 'Benzin', Şanzıman: 'DSG', 'Kasa tipi': 'Sedan',
  })) fireEvent.change(screen.getByLabelText(label), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: 'Kanıt klasörünü seç' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Kanıt' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Bu klasörü seç' }))
  fireEvent.click(screen.getByRole('button', { name: 'Kaynakları doğrula' }))
  expect(await screen.findByText(/Kilometre karşılaştırması bilinmiyor/u)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Kısmi araştırma paketini dosyaya kaydet' }))
  expect(port.save).toHaveBeenCalledWith('partial-case', expect.objectContaining({
    partial: true, operatorRecord, vehicle: expect.objectContaining({ mileageKm: null }),
  }), expect.any(AbortSignal))
})

it('saves complete research independently and sends final acceptance only with the selected association record', async () => {
  const { SessionContext } = await import('../../app/sessionContext')
  const { browse, port } = fixtures()
  const name = 'Hasar-Arac-Bagi-' + 'b'.repeat(64) + '.json'
  browse.mockResolvedValue({ kind: 'listed', rootName: 'Vaka', locationVersion: 8, entries: [
    { kind: 'directory', name: 'Kanıt' }, { kind: 'file', name: 'Eksper.pdf', size: 1000, modifiedAt: null },
    { kind: 'file', name, size: 500, modifiedAt: null },
  ] })
  const verified = { status: 'verified', amountKurus: 1000 } as const
  vi.mocked(port.evidence).mockResolvedValue({ currentTsb: verified, historicalTsb: verified, market: verified })
  vi.mocked(port.save).mockResolvedValue('test.zip')
  render(<SessionContext.Provider value={{ user: { id: 'operator', organizationId: 'org', roles: ['admin'] } } as unknown as import('../../app/sessionContext').SessionContextValue}>
    <ValueLossResearch caseId="acceptance-case" plate="06AAA123" caseDate="2026-01-10" browse={browse}
      port={{ ...port, saveBinding: vi.fn() }} onApply={() => true} />
  </SessionContext.Provider>)
  fireEvent.click(screen.getByRole('button', { name: 'Dosyadan eksper raporu seç' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Eksper.pdf' }))
  fireEvent.click(await screen.findByRole('button', { name: '06AAA123 plakalı dosya aracını doğrula' }))
  fireEvent.click(await screen.findByText('TSB ve rayiç araştırması'))
  for (const [label, value] of Object.entries({
    Model: 'Corolla', Donanım: 'Dream', Motor: '1.8', Yakıt: 'Hibrit', Şanzıman: 'Otomatik', 'Kasa tipi': 'Sedan',
  })) fireEvent.change(screen.getByLabelText(label), { target: { value } })
  fireEvent.click(screen.getByRole('button', { name: 'Kanıt klasörünü seç' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Kanıt' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Bu klasörü seç' }))
  fireEvent.click(screen.getByRole('button', { name: 'Kaynakları doğrula' }))
  const acceptance = await screen.findByRole('button', { name: 'Nihai vaka kabulünü kaydet' })
  expect(acceptance).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Araştırma paketini dosyaya kaydet' }))
  expect(await screen.findByText('Araştırma paketi kaydedildi: test.zip')).toBeVisible()
  expect(vi.mocked(port.save).mock.calls[0]?.[1]).not.toHaveProperty('finalAcceptance')
  fireEvent.click(screen.getByText('Hasar tablosu araç bağını belgeyle doğrula'))
  fireEvent.change(screen.getByLabelText('Hasar satırı aidiyet kaydı'), { target: { value: name } })
  expect(acceptance).toBeEnabled()
  fireEvent.click(acceptance)
  expect(await screen.findByText('Nihai vaka kabul paketi kaydedildi: test.zip')).toBeVisible()
  expect(port.save).toHaveBeenLastCalledWith('acceptance-case',
    expect.objectContaining({ bindingRecord: name, finalAcceptance: true }), expect.any(AbortSignal))
})
