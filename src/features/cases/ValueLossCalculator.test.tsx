import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { SessionContext, type SessionContextValue } from '../../app/sessionContext'
import type { ValueLossCalculatorPort } from '../../data/valueLossCalculatorPort'
import type { CaseRecord } from '../../types/case'
import { ValueLossCalculator } from './ValueLossCalculator'
import { VALUE_LOSS_SAVED_EVENT } from '../../app/valueLossSaved'
import { VALUE_LOSS_CALCULATOR_V2_VERSION } from '@hasarbotu/contracts'

const session = { user: { id: 'user-1', organizationId: 'org-1', roles: ['expert'] }, reportUnauthorized: vi.fn() } as unknown as SessionContextValue
const result = { amountMinor: 5_500_000, ruleVersion: VALUE_LOSS_CALCULATOR_V2_VERSION, calculationMethod: 'real_market_analysis' as const, issues: [] }
function sourceCase(fields: Record<string, string> = {}): CaseRecord {
  return { caseId: 'case-1', type: 'Trafik', lossDate: '2026-10-01', estimatedDamage: 100_000, eksist: { vehicleFields: { Marka: 'Toyota', 'Araç Tipi': 'Corolla Sedan', 'Model Yılı': '2024', 'Araç Tarife Grubu': 'OTOMOBİL', Kilometre: '50.000', 'Önceki Hasar Sayısı': '0', ...fields } } } as unknown as CaseRecord
}
const item = sourceCase()
function fixture(): ValueLossCalculatorPort {
  return { load: vi.fn().mockResolvedValue(null), catalog: vi.fn().mockResolvedValue({ vehicleGroupCode: 'A', ruleIdentity: result.ruleVersion, parts: [{ stableRuleId: 'part-1', label: 'SOL ÇAMURLUK', supportedOperations: ['replacement', 'repair', 'paint'], coefficients: { replacement: '1', repair: { light: '0.5', medium: '1', heavy: '1.5' }, paint: { full: '1', local: '0.5' } } }] }), preview: vi.fn().mockResolvedValue({ ...result, amountMinor: 1_000_000 }), calculate: vi.fn().mockResolvedValue(result) }
}
function view(port: ValueLossCalculatorPort, current = item, user = session) { return <SessionContext.Provider value={user}><ValueLossCalculator item={current} source="api" port={port} /></SessionContext.Provider> }
async function addPart() {
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Hasarlı parça' })).toBeEnabled())
  await userEvent.click(screen.getByRole('combobox', { name: 'Hasarlı parça' }))
  await userEvent.click(screen.getByRole('option', { name: 'SOL ÇAMURLUK' }))
  await userEvent.click(screen.getByRole('button', { name: 'Ekle' }))
}
async function fill() {
  fireEvent.change(screen.getByLabelText('Rayiç bedeli (TL)'), { target: { value: '1.000.000' } })
  await addPart()
}
const calculate = () => userEvent.click(screen.getByRole('button', { name: 'Hesapla' }))

describe('automatic value loss calculator', () => {
  it('applies the confirmed year and mileage to the live draft while preserving manual values', async () => {
    const current = { ...sourceCase(), caseId: 'research-prefill', plate: '34TST47', eksist: undefined }
    const request = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
      if (!options?.body) return Response.json({
        kind: 'listed', rootName: 'Vaka', locationVersion: 1,
        entries: [{ kind: 'file', name: 'Eksper.pdf', size: 1000, modifiedAt: null }],
      })
      const confirmed = JSON.parse(String(options.body)).confirmCaseVehicle
      return Response.json({
        sha256: 'a'.repeat(64), target: confirmed ? 'matched' : 'review', accidentDate: current.lossDate,
        accidentDateConflict: false, pendingRegions: 0, vehicles: [{ role: 'victim', selected: confirmed, page: 2 }],
        fields: confirmed ? [{ key: 'modelYear', value: '2014', page: 2 }, { key: 'mileage', value: '232238', page: 2 }] : [],
      })
    })
    try {
      render(view(fixture(), current))
      fireEvent.change(screen.getByLabelText('Model yılı'), { target: { value: ' ' } })
      fireEvent.change(screen.getByLabelText('Kilometre'), { target: { value: ' ' } })
      fireEvent.change(screen.getByLabelText('Rayiç bedeli (TL)'), { target: { value: '1.100.000' } })
      fireEvent.click(screen.getByRole('button', { name: 'Araştırma ve Otomasyon' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Dosyadan eksper raporu seç' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Eksper.pdf' }))
      fireEvent.click(await screen.findByRole('button', { name: '34TST47 plakalı dosya aracını doğrula' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Doğrulanan bilgileri hesaba al' }))
      const form = within(screen.getByRole('region', { name: 'Dosya bilgileri ve eksik hesap girdileri' }))
      expect(form.getByLabelText('Model yılı')).toHaveValue('2014')
      expect(form.getByLabelText('Kilometre')).toHaveValue('232238')
      expect(form.getByLabelText('Rayiç bedeli (TL)')).toHaveValue('1.100.000')
    } finally { request.mockRestore() }
  })
  it('updates the base and part amounts without saving the evolving draft', async () => {
    const port = {
      ...fixture(),
      preview: vi.fn(async (_caseId: string, input: Parameters<ValueLossCalculatorPort['calculate']>[1]) => ({
        ...result,
        amountMinor: input.partSelections?.[0]?.operation === 'replacement' ? 2_000_000
          : input.partSelections?.[0]?.operation === 'paint' ? 1_500_000 : 1_000_000,
      })),
    }
    render(view(port, sourceCase({ Kilometre: '1.500' })))
    expect(screen.getByRole('alert')).toHaveTextContent('Rayiç bedelini')
    expect(port.preview).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Rayiç bedeli (TL)'), { target: { value: '1.000.000' } })
    expect(await screen.findByText(/10\.000,00/)).toBeVisible()
    await addPart()
    expect(await screen.findByText(/20\.000,00/)).toBeVisible()
    await userEvent.selectOptions(screen.getByLabelText('SOL ÇAMURLUK işlemi'), 'paint')
    expect(await screen.findByText(/15\.000,00/)).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'SOL ÇAMURLUK işlemini kaldır' }))
    expect(await screen.findByText(/10\.000,00/)).toBeVisible()
    expect(port.calculate).not.toHaveBeenCalled()
    expect(screen.queryByText('Tutar ve hesap bilgileri bu dosyaya kaydedildi.')).not.toBeInTheDocument()
  })
  it('ignores an obsolete preview when a missing input is restored', async () => {
    const port = fixture()
    let resolve!: (value: typeof result) => void
    vi.mocked(port.preview).mockImplementationOnce(() => new Promise(done => { resolve = done }))
    render(view(port))
    fireEvent.change(screen.getByLabelText('Rayiç bedeli (TL)'), { target: { value: '1.000.000' } })
    await waitFor(() => expect(port.preview).toHaveBeenCalledTimes(1))
    fireEvent.change(screen.getByLabelText('Kilometre'), { target: { value: '' } })
    expect(screen.getByRole('alert')).toHaveTextContent('Kilometre')
    fireEvent.change(screen.getByLabelText('Kilometre'), { target: { value: '1.500' } })
    expect(await screen.findByText(/10\.000,00/)).toBeVisible()
    await act(async () => resolve(result))
    expect(screen.getByText(/10\.000,00/)).toBeVisible()
    expect(screen.queryByText(/55\.000,00/)).not.toBeInTheDocument()
  })
  it('revokes a confirmed cached amount when the case is subsequently marked heavy damage', async () => {
    const port = fixture(), mounted = render(view(port))
    await fill(); await calculate(); await screen.findByText(/55\.000,00/)
    mounted.rerender(view(port, { ...item, stage: 'Ağır Hasar/Pert' }))
    expect(screen.queryByText(/55\.000,00/)).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('ağır hasar')
    expect(screen.getByRole('button', { name: 'Hesapla' })).toBeDisabled()
    await calculate()
    expect(port.calculate).toHaveBeenCalledTimes(1)
  })
  it('keeps the file inputs visible after the last missing field is filled', async () => {
    const port = fixture()
    render(view(port, { ...item, estimatedDamage: 0 }))
    fireEvent.change(screen.getByLabelText('Hasar tutarı (TL)'), { target: { value: '100.000' } })
    await fill(); await calculate(); await screen.findByText(/55\.000,00/)
    expect(screen.getByRole('region', { name: 'Dosya bilgileri ve eksik hesap girdileri' })).toBeVisible()
    expect(screen.getByLabelText('Hasar tutarı (TL)')).toBeVisible()
    expect(screen.queryByLabelText('Araç durumu')).not.toBeInTheDocument()
  })
  it('restores the saved amount and full inputs after clearing the window session', async () => {
    const port = fixture()
    const view1 = render(view(port))
    await fill(); await calculate(); await screen.findByText(/55\.000,00/)
    const request = vi.mocked(port.calculate).mock.calls[0]![1]
    view1.unmount()
    sessionStorage.clear()
    port.loadCalculation = vi.fn().mockResolvedValue({ input: request, result, savedAt: '2026-11-10T12:00:00Z' })
    render(view(port))
    await screen.findByText(/55\.000,00/)
    expect(screen.getByLabelText('Rayiç bedeli (TL)')).toHaveValue('1000000')
    expect(screen.queryByLabelText('SOL ÇAMURLUK önceki durumu')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Hesap yöntemi')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Onarım sonrası piyasa değeri (TL)')).not.toBeInTheDocument()
  })
  it('shows the saved V1 amount with its own label until the user requests a V2 calculation', async () => {
    const port = fixture()
    const first = render(view(port))
    await fill(); await calculate(); await screen.findByText(/55\.000,00/)
    const { workbookVersion, ...input } = vi.mocked(port.calculate).mock.calls[0]![1]
    expect(workbookVersion).toBe(2)
    first.unmount()
    sessionStorage.clear()
    port.loadCalculation = vi.fn().mockResolvedValue({ input: { ...input, faultRateBasisPoints: 10000 }, result: { ...result, ruleVersion: 'calculator-reference/2026-07-01/1.3.0' }, savedAt: '2026-11-10T12:00:00Z' })
    render(view(port))
    expect(await screen.findByText('Kayıtlı önceki hesap')).toBeVisible()
    expect(screen.getByText(/55\.000,00/)).toBeVisible()
    expect(port.calculate).toHaveBeenCalledTimes(1)
  })
  it.each([
    [{ 'Önceki Ağır Hasar': 'Evet' }, 'ağır hasar'],
    [{ 'Araç Niteliği': 'Antika' }, 'Antika'],
    [{ 'Plaka Tipi': 'Yabancı' }, 'Yabancı plakalı'],
  ])('blocks cases with imported exclusions %j', (fields, message) => {
    const port = fixture()
    render(view(port, sourceCase(fields)))
    expect(screen.getByRole('alert')).toHaveTextContent(message)
    expect(screen.getByRole('button', { name: 'Hesapla' })).toBeDisabled()
  })
  it('calculates using imported vehicle, usage, damage amount and history count', async () => {
    const port = fixture()
    render(view(port)); await fill(); await calculate(); await screen.findByText(/55\.000,00/)
    expect(port.calculate).toHaveBeenCalledWith('case-1', expect.objectContaining({ vehicleIdentity: { manufacturer: 'Toyota', model: 'Corolla Sedan' }, bodyType: 'sedan', modelYear: 2024, usageValue: 50000, damageAmountMinor: 10_000_000, previousDamageCount: 0, partSelections: [expect.objectContaining({ stableRuleId: 'part-1', quantity: 1, material: 'unspecified', priorPartState: 'none' })] }))
  })
  it('preserves a disqualifying stored vehicle condition and discards its old amount', async () => {
    const port = fixture()
    const first = render(view(port))
    await fill(); await calculate(); await screen.findByText(/55\.000,00/)
    const key = `hasarbotu-value-loss-calculator-v1:org-1:user-1:case-1`
    const stored = JSON.parse(sessionStorage.getItem(key)!)
    first.unmount()
    sessionStorage.setItem(key, JSON.stringify({ ...stored, draft: { ...stored.draft, calculationBasis: 'market_difference', vehicleCondition: 'prior_heavy_damage', postRepairMarketValue: '900000' } }))
    render(view(port))
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Hasarlı parça' })).toBeEnabled())
    expect(screen.queryByText(/55\.000,00/)).not.toBeInTheDocument()
    await calculate()
    expect(screen.getByRole('alert')).toHaveTextContent('ağır hasar')
    expect(port.calculate).toHaveBeenCalledTimes(1)
  })
  it('keeps source identity concise and exposes the body classification needed by the guide', async () => {
    render(view(fixture())); await addPart()
    for (const label of ['Marka', 'Model', 'SOL ÇAMURLUK konumu', 'SOL ÇAMURLUK adedi']) expect(screen.queryByLabelText(label, { exact: true })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Kasa / araç yapısı')).toHaveValue('sedan')
    expect(screen.queryByLabelText('SOL ÇAMURLUK malzemesi')).not.toBeInTheDocument()
    expect(screen.queryByText('Aynı parçaya farklı konum ekle')).not.toBeInTheDocument()
    expect(screen.queryByText('Kaynakla doğrulanmış referans katsayıları')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Dosyadan alınan araç bilgileri')).toHaveTextContent('Toyota · Corolla Sedan · Sedan')
  })
  it('offers only replacement, repair and paint', async () => {
    render(view(fixture())); await addPart()
    expect(Array.from((screen.getByLabelText('SOL ÇAMURLUK işlemi') as HTMLSelectElement).options, option => option.text))
      .toEqual(['Değişim', 'Onarım', 'Boya'])
    expect(screen.queryByLabelText('SOL ÇAMURLUK önceki durumu')).not.toBeInTheDocument()
  })
  it('does not default a missing previous damage count to zero', async () => {
    const port = fixture()
    render(view(port, sourceCase({ 'Önceki Hasar Sayısı': '' }))); await fill(); await calculate()
    expect(screen.getByRole('alert')).toHaveTextContent('Önceki hasar sayısı bilinmiyor')
    expect(port.calculate).not.toHaveBeenCalled()
  })
  it.each(['repair_paint', 'replacement_paint'] as const)('keeps %s on one physical row', async operation => {
    const port = fixture()
    render(view(port)); await fill(); await userEvent.selectOptions(screen.getByLabelText('SOL ÇAMURLUK işlemi'), operation.replace('_paint', ''))
    await userEvent.click(screen.getByLabelText('SOL ÇAMURLUK boya da uygulandı'))
    await userEvent.selectOptions(screen.getByLabelText('SOL ÇAMURLUK boya türü'), 'local')
    if (operation === 'repair_paint') await userEvent.click(screen.getByLabelText('Parça bedeli veya işçilik bilinmiyor'))
    await calculate(); await screen.findByText(/55\.000,00/)
    expect(screen.getAllByText('SOL ÇAMURLUK', { selector: 'strong' })).toHaveLength(1)
    expect(port.calculate).toHaveBeenCalledWith('case-1', expect.objectContaining({ partSelections: [expect.objectContaining({ operation, paintMode: 'local' })] }))
  })
  it('requires actual repair inputs and permits the documented unknown price path', async () => {
    const port = fixture()
    render(view(port)); await fill(); await userEvent.selectOptions(screen.getByLabelText('SOL ÇAMURLUK işlemi'), 'repair'); await calculate()
    expect(screen.getByRole('alert')).toHaveTextContent('yeni parça bedelini')
    expect(port.calculate).not.toHaveBeenCalled()
    await userEvent.click(screen.getByLabelText('Parça bedeli veya işçilik bilinmiyor')); await calculate(); await screen.findByText(/55\.000,00/)
  })
  it('allows an Excel base calculation with no coefficient-bearing part and unknown fault', async () => {
    const port = fixture()
    render(view(port))
    fireEvent.change(screen.getByLabelText('Rayiç bedeli (TL)'), { target: { value: '1.000.000' } })
    await calculate(); await screen.findByText(/55\.000,00/)
    expect(port.calculate).toHaveBeenCalledWith('case-1', expect.objectContaining({ workbookVersion: 2, faultRateBasisPoints: null, partSelections: [] }))
  })
  it('rejects duplicate physical parts', async () => {
    render(view(fixture())); await fill(); await addPart()
    expect(screen.getByRole('alert')).toHaveTextContent('zaten eklendi')
  })
  it('invalidates a result and ignores a response for obsolete inputs', async () => {
    const port = fixture()
    render(view(port)); await fill(); await calculate(); await screen.findByText(/55\.000,00/)
    fireEvent.change(screen.getByLabelText('Rayiç bedeli (TL)'), { target: { value: '1.100.000' } })
    expect(screen.queryByText(/55\.000,00/)).not.toBeInTheDocument()
    let resolve!: (value: typeof result) => void
    vi.mocked(port.calculate).mockImplementationOnce(() => new Promise(done => { resolve = done })); await calculate()
    fireEvent.change(screen.getByLabelText('Rayiç bedeli (TL)'), { target: { value: '1.200.000' } })
    const saved = vi.fn()
    window.addEventListener(VALUE_LOSS_SAVED_EVENT, saved, { once: true })
    await act(async () => resolve(result)); expect(screen.queryByText(/55\.000,00/)).not.toBeInTheDocument()
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({ detail: { caseId: 'case-1' } }))
  })
  it('retains inputs and result across navigation and isolates another case', async () => {
    const port = fixture(), mounted = render(view(port))
    await fill(); await calculate(); await screen.findByText(/55\.000,00/); mounted.unmount()
    const reopened = render(view(port))
    expect(screen.getByLabelText('Rayiç bedeli (TL)')).toHaveValue('1.000.000'); expect(screen.getByText(/55\.000,00/)).toBeInTheDocument()
    reopened.rerender(view(port, { ...item, caseId: 'case-2' })); expect(screen.queryByText(/55\.000,00/)).not.toBeInTheDocument()
  })
  it.each([2, undefined])('restores inputs from draft format %s', async formatVersion => {
    const port = fixture(), mounted = render(view(port))
    await fill(); await calculate(); await screen.findByText(/55\.000,00/); mounted.unmount()
    const key = 'hasarbotu-value-loss-calculator-v1:org-1:user-1:case-1', stored = JSON.parse(sessionStorage.getItem(key)!)
    sessionStorage.setItem(key, JSON.stringify({ ...stored, verificationVersion: 2, draft: { ...stored.draft, formatVersion } }))
    render(view(port))
    expect(screen.getByLabelText('Rayiç bedeli (TL)')).toHaveValue('1.000.000')
    expect(screen.getByLabelText('SOL ÇAMURLUK işlemi')).toHaveValue('replacement')
    expect(screen.queryByText(/55\.000,00/)).not.toBeInTheDocument()
  })
  it('updates automatic source fields while retaining the entered market value', async () => {
    const port = fixture(), mounted = render(view(port))
    await fill(); await calculate(); await screen.findByText(/55\.000,00/)
    mounted.rerender(view(port, sourceCase({ 'Model Yılı': '2023' })))
    expect(screen.getByLabelText('Model yılı')).toHaveValue('2023'); expect(screen.getByLabelText('Rayiç bedeli (TL)')).toHaveValue('1.000.000')
    expect(screen.queryByText(/55\.000,00/)).not.toBeInTheDocument()
  })
  it('shows a server issue without fabricating an amount', async () => {
    const port = fixture()
    vi.mocked(port.calculate).mockResolvedValue({ ...result, amountMinor: null, issues: [{ field: 'parts', message: 'Kontrol gerekli' }] })
    render(view(port)); await fill(); await calculate()
    expect(await screen.findByRole('alert')).toHaveTextContent('Kontrol gerekli'); expect(screen.queryByText(/55\.000,00/)).not.toBeInTheDocument()
  })
  it('refuses an outdated API calculation instead of presenting it under the revised method', async () => {
    const port = fixture()
    vi.mocked(port.calculate).mockResolvedValue({ ...result, ruleVersion: 'calculator-reference/2026-07-01/1.2.0' })
    render(view(port)); await fill(); await calculate()
    expect(await screen.findByRole('alert')).toHaveTextContent('Hesaplama servisi güncel değil')
    expect(screen.queryByText(/55\.000,00/)).not.toBeInTheDocument()
  })
})
