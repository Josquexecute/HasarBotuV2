import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FolderRecovery } from './FolderRecovery'
import { MemoryRouter } from 'react-router'
import { FolderAlertsContext } from '../../data/useFolderAlerts'

const id = '019fe084-1ec1-7797-835a-777eb0cc59c2'
const check = { id, requestedAt: '2026-11-11T10:00:00.000Z', completedAt: null, repaired: null, remaining: null }
const row = { caseId: id, plate: '72 ACJ 327', officeNumber: '2026/863', relativePath: '2026 OFİS/Kasım 2026/72ACJ327', status: 'needs_check',
  version: 2, locationVersion: 1, archived: false, lifecycleStatus: 'open', caseType: 'casco', insurerClaimNumber: null, lossDate: null, storageRootKey: 'office', sourceFolderId: '123', locationUpdatedAt: '2026-11-11T10:00:00.000Z',
  disposition: null, explanation: null, hasActiveOperations: false, documentCount: 2, noteCount: 1 }
const response = (body: unknown, status = 200) => new Response(JSON.stringify(typeof body === 'object' && body && 'items' in body ? { truncated: false, ...body } : body), { status, headers: { 'content-type': 'application/json' } })
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('operator folder recovery', () => {
  it('filters the combined reasons by open case, plate and office number without losing the full list', () => {
    const missing = {code:'missing_target',level:'warning' as const,title:'Sunucuda belge eksik',step:'Kopyaları inceleyin.'}
    const conflict = {...missing,code:'case_content_conflict',title:'Belge sürümleri çakışıyor'}
    const items = [
      {caseId:id,plate:'34 ABC 123',office:'2026/765',archived:false,lifecycleStatus:'closed' as const,reasons:[conflict]},
      {caseId:id.slice(0,-1)+'3',plate:'06 DEF 45',office:'2026/124',archived:false,lifecycleStatus:'open' as const,reasons:[missing,conflict]},
    ]
    render(<MemoryRouter><FolderAlertsContext.Provider value={{ reload:vi.fn(),failed:false,data:{
      scannedAt:null,sourceCheckedAt:null,notices:[],items,
    } }}><FolderRecovery /></FolderAlertsContext.Provider></MemoryRouter>)
    const panel = within(screen.getByRole('region',{name:'Klasör uyarıları'}))
    expect(panel.getByRole('option',{name:'Belge sürümleri çakışıyor (2)'})).toBeInTheDocument()
    fireEvent.change(panel.getByLabelText('Dosya durumu'),{target:{value:'open'}})
    expect(panel.queryByText('34 ABC 123')).toBeNull()
    fireEvent.change(panel.getByLabelText('Uyarı türü'),{target:{value:missing.title}})
    const query=panel.getByLabelText('Uyarılarda ara')
    fireEvent.change(query,{target:{value:'06def45'}})
    expect(panel.getByText('06 DEF 45')).toBeInTheDocument()
    fireEvent.change(query,{target:{value:'2026/765'}})
    expect(panel.getByText(/eşleşen uyarı yok/)).toBeInTheDocument()
    fireEvent.click(panel.getByRole('button',{name:'Filtreleri temizle'}))
    expect(panel.getAllByRole('listitem')).toHaveLength(2)
  })
  it('opens the exact office record, links its case and keeps stale results marked', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ items: [row], latestCheck: null }))
    vi.stubGlobal('fetch', fetcher)
    const reload = vi.fn()
    const item = { caseId: id, office: row.officeNumber, plate: row.plate, archived: false,
      reasons: [{ level: 'blocked' as const, title: 'Taşıma durdu', code: 'case_not_fresh', step: 'İçerikleri karşılaştırın.' }] }
    render(<MemoryRouter><FolderAlertsContext.Provider value={{ reload, failed: true, data: {
      items: [item], scannedAt: null, sourceCheckedAt: null, notices: ['Tarama başarısız.'],
    } }}><FolderRecovery /></FolderAlertsContext.Provider></MemoryRouter>)
    expect(screen.getByText('Taşıma durdu')).toBeInTheDocument()
    expect(screen.getByText(/Önceki sonuçlar gösteriliyor/)).toBeInTheDocument()
    expect(screen.getByText('Tarama başarısız.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Dosyayı aç' })).toHaveAttribute('href', '/dosyalar/' + id)
    fireEvent.click(screen.getByRole('button', { name: 'Listeyi yenile' }))
    expect(reload).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: '2026/863 kaydını incele' }))
    expect(await screen.findByRole('table')).toBeInTheDocument()
    expect(fetcher.mock.calls[0]?.[0]).toContain('search=2026%2F863')
  })
  it.each([false, true])('requests a plate and folder correction (archived: %s)', async archived => {
    const old = { ...row, plate: '998 - WKS123', archived, lifecycleStatus: archived ? 'open' : 'closed', pendingCorrectedPlate: null }
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ items: [old], latestCheck: null }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(response({ items: [{ ...old, pendingCorrectedPlate: '01 WKS 123', disposition: 'recovery_requested' }], latestCheck: null }))
    vi.stubGlobal('fetch', fetcher)
    render(<FolderRecovery />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Plaka' }), { target: { value: '998WKS123' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bul' })) })
    fireEvent.click(screen.getByRole('button', { name: 'Plakayı düzelt ve klasörü bağla' }))
    const dialog = within(screen.getByRole('alertdialog'))
    fireEvent.change(dialog.getByRole('textbox', { name: 'Doğru plaka' }), { target: { value: '01 WKS 123' } })
    fireEvent.change(dialog.getByRole('textbox', { name: 'Açıklama' }), { target: { value: 'Ruhsat ile doğrulandı' } })
    fireEvent.click(dialog.getByRole('checkbox'))
    await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'İşlemi onayla' })) })
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toMatchObject({
      action: 'correct_plate', correctedPlate: '01 WKS 123', expectedVersion: 2, expectedLocationVersion: 1, renameFolder: true,
    })
    expect(screen.getByRole('status')).toHaveTextContent('Plaka düzeltme isteği kaydedildi')
    expect(screen.queryByRole('button', { name: 'Plakayı düzelt ve klasörü bağla' })).toBeNull()
  })
  it('lists automatically archived foreign plates without writing or requiring a plate search', async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ items: [
      { ...row, plate: '999SHGAA82', archived: true, registeredIdentity: 'workspace' },
    ], latestCheck: null }))
    vi.stubGlobal('fetch', fetcher)
    render(<FolderRecovery />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yabancı plaka arşivini denetle' })) })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0]?.[0]).toBe('/api/v1/administration/folder-management?archiveAudit=true')
    expect(fetcher.mock.calls[0]?.[1]?.method ?? 'GET').toBe('GET')
    expect(screen.getByText('999SHGAA82')).toBeInTheDocument()
    expect(screen.getByText('Kayıtlı kimlik kanıtı: Çalışma klasörü')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Dosyayı aç' })).not.toBeInTheDocument()
  })
  it('can read the rest of an archive audit without losing the earlier results', async () => {
    const secondId = '019fe084-1ec1-7797-835a-777eb0cc59c4'
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ items: [{ ...row, archived: true }], latestCheck: null, truncated: true, nextArchiveCursor: id }))
      .mockResolvedValueOnce(response({ items: [{ ...row, caseId: secondId, officeNumber: '2026/865', archived: true }], latestCheck: null, nextArchiveCursor: null }))
    vi.stubGlobal('fetch', fetcher)
    render(<FolderRecovery />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Yabancı plaka arşivini denetle' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sonraki arşiv kayıtlarını göster' })) })
    expect(fetcher.mock.calls[1]?.[0]).toBe(`/api/v1/administration/folder-management?archiveAudit=true&after=${id}`)
    expect(screen.getByText('2026/863', { selector: 'td' })).toBeInTheDocument()
    expect(screen.getByText('2026/865', { selector: 'td' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Sonraki arşiv kayıtlarını göster' })).not.toBeInTheDocument()
  })
  it('finds the archived record and waits for a completed worker scan before reporting the result', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn()
      .mockResolvedValueOnce(response({ items: [row], latestCheck: null }))
      .mockResolvedValueOnce(response(check, 202))
      .mockResolvedValueOnce(response({ items: [row], latestCheck: check }))
      .mockResolvedValueOnce(response({ items: [{ ...row, status: 'verified' }], latestCheck: { ...check, completedAt: '2026-11-11T10:00:30.000Z', repaired: 1, remaining: 0 } }))
    vi.stubGlobal('fetch', fetcher)
    render(<FolderRecovery />)
    fireEvent.change(screen.getByLabelText('Plaka'), { target: { value: '72ACJ327' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bul' })) })
    expect(screen.getByText('2026/863')).toBeInTheDocument()
    expect(screen.getByText('Kontrol gerekiyor')).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Kontrol et ve düzelt' })) })
    expect(screen.getByRole('status')).toHaveTextContent('kontrol ediliyor')
    expect(screen.queryByText(/Ofis taraması tamamlandı/)).not.toBeInTheDocument()
    await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
    expect(screen.getByRole('status')).toHaveTextContent('Ofis taraması tamamlandı')
    expect(screen.getByText('Bağlantı doğrulanmış')).toBeInTheDocument()
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ method: 'POST', credentials: 'include', body: '{}' })
  })
  it('keeps unresolved matches visible without claiming a repair succeeded', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(response(check, 202)).mockResolvedValueOnce(response({ items: [row], latestCheck: { ...check, completedAt: '2026-11-11T10:00:30.000Z', repaired: 4, remaining: 1 } })))
    render(<FolderRecovery />)
    fireEvent.change(screen.getByLabelText('Plaka'), { target: { value: '72ACJ327' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Kontrol et ve düzelt' })) })
    expect(screen.getByRole('status')).toHaveTextContent('Bu plakada hâlâ kontrol gereken 1 kayıt var')
    expect(screen.getByText('Kontrol gerekiyor')).toBeInTheDocument()
  })
  it('shows authorization failure and cancels an in-progress check when leaving the page', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ error: { message: 'Erişim yetkiniz yok.' } }, 403)))
    const view = render(<FolderRecovery />)
    fireEvent.change(screen.getByLabelText('Plaka'), { target: { value: '72ACJ327' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bul' })) })
    expect(screen.getByRole('alert')).toHaveTextContent('Erişim yetkiniz yok.')
    let signal: AbortSignal | undefined
    vi.stubGlobal('fetch', vi.fn((_url, init) => { signal = init.signal; return new Promise(() => {}) }))
    fireEvent.click(screen.getByRole('button', { name: 'Kontrol et ve düzelt' }))
    view.unmount()
    expect(signal?.aborted).toBe(true)
  })
  it('removes only the selected duplicate after a reason and explicit confirmation; cancellation does not write', async () => {
    const other = { ...row, caseId: '019fe084-1ec1-7797-835a-777eb0cc59c3', officeNumber: '2026/864', status: 'verified' }
    const fetcher = vi.fn().mockResolvedValueOnce(response({ items: [row, other], latestCheck: null }))
      .mockResolvedValueOnce(new Response(null, { status: 204 })).mockResolvedValueOnce(response({ items: [other], latestCheck: null }))
    vi.stubGlobal('fetch', fetcher)
    render(<FolderRecovery />)
    fireEvent.change(screen.getByLabelText('Plaka'), { target: { value: '09FC215' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bul' })) })
    const selected = screen.getByText('2026/863', { selector: 'td' }).closest('tr')!
    fireEvent.click(within(selected).getByText('Ayrıntılar ve işlemler · 2026/863'))
    fireEvent.click(within(selected).getByRole('button', { name: 'Bottan kaldır' }))
    expect(screen.getByRole('button', { name: 'İşlemi onayla' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Vazgeç' }))
    expect(fetcher).toHaveBeenCalledTimes(1)
    fireEvent.click(within(selected).getByRole('button', { name: 'Bottan kaldır' }))
    fireEvent.change(screen.getByLabelText('Neden'), { target: { value: 'duplicate' } })
    fireEvent.change(screen.getByLabelText('Açıklama'), { target: { value: 'Olmayan klasöre ait mükerrer kayıt' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /karşılaştırdım/ }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'İşlemi onayla' })) })
    expect(fetcher.mock.calls[1]?.[0]).toBe(`/api/v1/administration/folder-management/${id}/decision`)
    expect(JSON.parse(fetcher.mock.calls[1]?.[1].body)).toEqual({ action: 'remove', expectedVersion: 2, expectedLocationVersion: 1, reason: 'duplicate', explanation: 'Olmayan klasöre ait mükerrer kayıt' })
    expect(screen.queryByText('2026/863', { selector: 'td' })).not.toBeInTheDocument()
    expect(screen.getByText('2026/864', { selector: 'td' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Otomatik tarama geri getirmez')
  })
  it('starts an office scan after confirming a missing folder and displays the repaired path', async () => {
    const repairedPath = '2026 OFİS/Aralık 2026/72ACJ327'
    const fetcher = vi.fn().mockResolvedValueOnce(response({ items: [row], latestCheck: null }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(response(check, 202))
      .mockResolvedValueOnce(response({
        items: [{ ...row, relativePath: repairedPath, status: 'verified' }],
        latestCheck: { ...check, completedAt: '2026-11-11T10:00:30.000Z', repaired: 1, remaining: 0 },
      }))
    vi.stubGlobal('fetch', fetcher)
    render(<FolderRecovery />)
    fireEvent.change(screen.getByLabelText('Plaka'), { target: { value: '72ACJ327' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bul' })) })
    fireEvent.click(screen.getByText('Ayrıntılar ve işlemler · 2026/863'))
    fireEvent.click(screen.getByRole('button', { name: 'Kayıtlı klasörü yeniden doğrula' }))
    fireEvent.change(screen.getByLabelText('Neden'), { target: { value: 'missing_folder' } })
    fireEvent.change(screen.getByLabelText('Açıklama'), { target: { value: 'Kayıtlı yolda bulunamadı' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /karşılaştırdım/ }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'İşlemi onayla' })) })
    expect(JSON.parse(fetcher.mock.calls[1]?.[1].body)).toMatchObject({ action: 'dispute', reason: 'missing_folder' })
    expect(fetcher.mock.calls[2]?.[0]).toBe('/api/v1/administration/folder-recovery/check')
    expect(screen.getByText(repairedPath, { selector: 'td' })).toBeInTheDocument()
    expect(screen.getByText('Bağlantı doğrulanmış')).toBeInTheDocument()
  })
  it('shows removed records on request and never claims they have been restored before verification', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ items: [{ ...row, archived: true, disposition: 'removed' }], latestCheck: null }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(response({ items: [{ ...row, archived: true, disposition: 'recovery_requested' }], latestCheck: null }))
    vi.stubGlobal('fetch', fetcher)
    render(<FolderRecovery />)
    fireEvent.change(screen.getByLabelText('Plaka'), { target: { value: '72ACJ327' } })
    fireEvent.click(screen.getByLabelText('Kaldırılanları da göster'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bul' })) })
    expect(fetcher.mock.calls[0]?.[0]).toContain('includeRemoved=true')
    expect(screen.getByText('Bottan kaldırılmış')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Ayrıntılar ve işlemler · 2026/863'))
    fireEvent.click(screen.getByRole('button', { name: 'Kaldırmayı geri al' }))
    fireEvent.change(screen.getByLabelText('Açıklama'), { target: { value: 'Klasör tekrar bulundu' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /karşılaştırdım/ }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'İşlemi onayla' })) })
    expect(screen.getByText('Geri getirme doğrulaması bekleniyor')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Dosyayı aç' })).not.toBeInTheDocument()
  })
  it('preserves the selected record and shows a stale-version error when another user changes it', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(response({ items: [row], latestCheck: null }))
      .mockResolvedValueOnce(response({ error: { message: 'Kayıt değişti. Bul ile güncelleyin.' } }, 409))
    vi.stubGlobal('fetch', fetcher)
    render(<FolderRecovery />)
    fireEvent.change(screen.getByLabelText('Plaka'), { target: { value: '72ACJ327' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bul' })) })
    fireEvent.click(screen.getByText('Ayrıntılar ve işlemler · 2026/863'))
    fireEvent.click(screen.getByRole('button', { name: 'Bottan kaldır' }))
    fireEvent.change(screen.getByLabelText('Açıklama'), { target: { value: 'Klasör bulunamadı' } })
    fireEvent.click(screen.getByRole('checkbox', { name: /karşılaştırdım/ }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'İşlemi onayla' })) })
    expect(screen.getByRole('alert')).toHaveTextContent('Kayıt değişti')
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(screen.getByText('2026/863', { selector: 'td' })).toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
  it('disables mutations while file work is active and hides stale rows when changing the search', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ items: [{ ...row, hasActiveOperations: true }], latestCheck: null })))
    render(<FolderRecovery />)
    fireEvent.change(screen.getByLabelText('Plaka'), { target: { value: '72ACJ327' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bul' })) })
    fireEvent.click(screen.getByText('Ayrıntılar ve işlemler · 2026/863'))
    expect(screen.getByRole('button', { name: 'Bottan kaldır' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Kayıtlı klasörü yeniden doğrula' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Plaka'), { target: { value: '34ABC123' } })
    expect(screen.queryByText('2026/863', { selector: 'td' })).not.toBeInTheDocument()
  })
  it('can stop waiting without claiming the server scan was cancelled and can search again', async () => {
    vi.useFakeTimers()
    const fetcher = vi.fn().mockResolvedValueOnce(response(check, 202))
      .mockResolvedValueOnce(response({ items: [row], latestCheck: check }))
      .mockResolvedValueOnce(response({ items: [row], latestCheck: check }))
    vi.stubGlobal('fetch', fetcher)
    render(<FolderRecovery />)
    fireEvent.change(screen.getByLabelText('Plaka'), { target: { value: '72ACJ327' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Kontrol et ve düzelt' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Kontrol sonucunu beklemeyi bırak' })) })
    expect(screen.getByRole('status')).toHaveTextContent('tarama devam edebilir')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bul' })) })
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(screen.getByText('2026/863', { selector: 'td' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Ofis taraması beklemede')
  })

  it('shows the recorded result when returning to the page after a scan finished', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response({ items: [row], latestCheck: { ...check, completedAt: '2026-11-11T10:00:30.000Z', repaired: 4, remaining: 1 } })))
    render(<FolderRecovery />)
    fireEvent.change(screen.getByLabelText('Plaka'), { target: { value: '72ACJ327' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bul' })) })
    expect(screen.getByRole('status')).toHaveTextContent('Son ofis taraması')
    expect(screen.getByRole('status')).toHaveTextContent('Bu plakada hâlâ kontrol gereken 1 kayıt var')
  })
})
