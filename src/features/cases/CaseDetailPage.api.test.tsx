import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { SessionContext, type SessionContextValue } from '../../app/sessionContext'
import { DATA_SOURCE_STORAGE_KEY } from '../../data/ports'
import { CaseListCacheContext, createCaseListCache } from '../../data/caseListCache'
import { createMockCasesAdapter } from '../../data/mockAdapter'
import { mockCases } from '../../mocks/cases'
import { CaseDetailPage } from './CaseDetailPage'

function CurrentLocation() {
  const location = useLocation()
  return <output aria-label="Geçerli dosya bağlantısı">{location.pathname}{location.search}{location.hash}</output>
}

const CLOSED_CASE = {
  id: 'case-closed-38',
  caseType: 'casco' as const,
  officeCaseNumber: '2026/3802',
  notificationFormNumber: null,
  insurerClaimNumber: null,
  plate: '34 API 380',
  status: 'closed' as const,
  stage: 'closed' as const,
  responsibleUserId: null,
  expertUserId: null,
  serviceId: null,
  serviceProfile: null,
  insurerId: null,
  followUpDate: null,
  lossDate: '2026-07-10',
  notificationDate: '2026-07-11',
  lastInterventionAt: '2026-07-16T09:00:00.000Z',
  createdAt: '2026-07-11T08:00:00.000Z',
  updatedAt: '2026-07-16T09:00:00.000Z',
  version: 4,
  legacyReferences: { responsibleNames: [], expertNames: [], serviceNames: [] },
}

describe('CaseDetailPage gercek API dogruluk siniri', () => {
  it('follows the filtered order across a page boundary without downloading all open cases', async () => {
    window.localStorage.setItem(DATA_SOURCE_STORAGE_KEY, 'api')
    const ids = ['case-closed-38', 'case-closed-26', 'case-closed-12']
    const rows = ids.map(caseId => ({ ...mockCases[0]!, caseId }))
    const query = { status: 'closed' as const, search: 'API', page: 1, pageSize: 2, sortBy: 'plate' as const, sortDirection: 'desc' as const }
    const page = { items: rows.slice(0, 2), page: 1, pageSize: 2, totalCount: 3, totalPages: 2 }
    const listCasePage = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ ...page, page: 2, items: rows.slice(2) })
    const cache = createCaseListCache()
    cache.write({ scope: 'api::', port: { ...createMockCasesAdapter(), listCasePage }, query, queryKey: JSON.stringify(query), pages: [page] })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const id = ids.find(value => String(input).includes(`/cases/${value}?`))
      return id ? Response.json({ case: { ...CLOSED_CASE, id, plate: `34 API ${id.slice(-2)}0` } }) : Response.json({})
    })
    try {
      render(<CaseListCacheContext.Provider value={cache}><MemoryRouter initialEntries={[{ pathname: '/dosyalar/case-closed-38', state: { fromCaseList: true } }]}>
        <Routes><Route path="/dosyalar/:caseId" element={<CaseDetailPage />} /></Routes>
      </MemoryRouter></CaseListCacheContext.Provider>)
      const next = () => screen.getByRole('button', { name: 'Sonraki dosyaya geç' })
      await screen.findByText('34 API 380')
      await userEvent.click(next())
      await screen.findByText('34 API 260')
      expect(listCasePage).not.toHaveBeenCalled()
      await userEvent.click(next())
      await screen.findByText(/Sonraki dosya yüklenemedi/)
      await userEvent.click(next())
      await screen.findByText('34 API 120')
      expect(next()).toBeDisabled()
      expect(listCasePage).toHaveBeenLastCalledWith({ ...query, page: 2 })
      await userEvent.click(screen.getByRole('button', { name: 'Önceki dosyaya geç' }))
      await screen.findByText('34 API 260')
      expect(fetchSpy.mock.calls.filter(([url]) => String(url).startsWith('/api/v1/cases?'))).toHaveLength(0)
    } finally { fetchSpy.mockRestore(); window.localStorage.removeItem(DATA_SOURCE_STORAGE_KEY) }
  })
  it.each(['blocked', 'full'] as const)('keeps case navigation working when session storage is %s', async (failure) => {
    window.localStorage.setItem(DATA_SOURCE_STORAGE_KEY, 'api')
    const sessionStorage = window.sessionStorage
    const setItem = Storage.prototype.setItem
    const storageSpy = failure === 'blocked'
      ? vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new DOMException('Storage blocked', 'SecurityError') })
      : vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
        if (this === sessionStorage) throw new DOMException('Storage full', 'QuotaExceededError')
        setItem.call(this, key, value)
      })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => new Response(JSON.stringify(
      String(input).includes('case-closed-38?')
        ? { case: CLOSED_CASE }
        : { items: [], pageInfo: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0 } },
    ), { status: 200, headers: { 'content-type': 'application/json' } }))
    try {
      render(<MemoryRouter initialEntries={['/dosyalar/case-closed-38']}>
        <Routes><Route path="/dosyalar/:caseId" element={<CaseDetailPage />} /></Routes>
      </MemoryRouter>)
      expect(await screen.findByText('34 API 380')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Özet' })).toHaveClass('is-active')
      await userEvent.click(screen.getByRole('button', { name: 'Geçmiş' }))
      expect(screen.getByRole('button', { name: 'Geçmiş' })).toHaveClass('is-active')
    } finally {
      storageSpy.mockRestore()
      fetchSpy.mockRestore()
    }
  })

  it.each([
    { roles: ['read_only'] as const, permissions: ['case_read'] as const },
    { roles: ['expert'] as const, permissions: ['case_read'] as const },
  ])('disables editing when the current permissions forbid case writes: $roles', async ({ roles, permissions }) => {
    window.localStorage.setItem(DATA_SOURCE_STORAGE_KEY, 'api')
    window.sessionStorage.setItem('hasarbotu-active-case-tab', 'Özet')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => new Response(JSON.stringify(
      String(input).includes('case-closed-38?')
        ? { case: { ...CLOSED_CASE, status: 'open', stage: 'inspection_pending' } }
        : { items: [], pageInfo: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0 } },
    ), { status: 200, headers: { 'content-type': 'application/json' } }))
    const session: SessionContextValue = {
      mode: 'api', status: 'authenticated', notice: null,
      user: { id: 'reader', organizationId: 'org', email: 'reader@example.test', displayName: 'Reader', roles, permissions },
      login: vi.fn(), logout: vi.fn(), reportUnauthorized: vi.fn(),
    }
    render(<SessionContext.Provider value={session}><MemoryRouter initialEntries={['/dosyalar/case-closed-38']}>
      <Routes><Route path="/dosyalar/:caseId" element={<CaseDetailPage />} /></Routes>
    </MemoryRouter></SessionContext.Provider>)
    expect(await screen.findByRole('button', { name: 'Temel Bilgileri Düzenle' })).toBeDisabled()
  })

  it('aynı dosyada bağlantıyla evrak ve operasyon sekmesine geçer, elle seçilen sekmeyi korur', async () => {
    window.localStorage.setItem(DATA_SOURCE_STORAGE_KEY, 'api')
    window.sessionStorage.setItem('hasarbotu-active-case-tab', 'Özet')
    vi.spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL) => {
      const url = String(input)
      const body = url.includes('case-closed-38?') ? { case: CLOSED_CASE }
        : url.endsWith('/operations') ? { caseId: CLOSED_CASE.id, asOfDate: '2026-10-13', notes: [], tasks: [], followUpHistory: [], permissions: { canWrite: false, canCompleteTasks: false } }
        : { items: [], pageInfo: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0 } }
      return { ok: true, status: 200, json: async () => body } as Response
    }) as typeof fetch)
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={['/dosyalar/case-closed-38?tab=documents']}>
      <Link to="/dosyalar/case-closed-38?tab=operations">Operasyon bağlantısı</Link>
      <Link to="/dosyalar/case-closed-38?tab=documents">Evrak bağlantısı</Link>
      <Routes><Route path="/dosyalar/:caseId" element={<CaseDetailPage />} /></Routes>
    </MemoryRouter>)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Evrak' })).toHaveClass('is-active'), { timeout: 15_000 })
    expect(screen.queryByText('Algılanan evraklar')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Özet' }))
    expect(screen.getByRole('button', { name: 'Özet' })).toHaveClass('is-active')
    await user.click(screen.getByRole('link', { name: 'Operasyon bağlantısı' }))
    expect(screen.getByRole('button', { name: 'Operasyon' })).toHaveClass('is-active')
    await user.click(screen.getByRole('link', { name: 'Evrak bağlantısı' }))
    expect(screen.getByRole('button', { name: 'Evrak' })).toHaveClass('is-active')
  })

  it('kaldırılmış İşçilik sekmesi kaydedilmiş olsa da özeti açar ve işçilik isteği yapmaz', async () => {
    window.localStorage.setItem(DATA_SOURCE_STORAGE_KEY, 'api')
    window.sessionStorage.setItem('hasarbotu-active-case-tab', 'İşçilik')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL) => {
      const body = String(input).includes('case-closed-38?')
        ? { case: CLOSED_CASE }
        : { items: [], pageInfo: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0 } }
      return { ok: true, status: 200, json: async () => body } as Response
    }) as typeof fetch)
    render(<MemoryRouter initialEntries={['/dosyalar/case-closed-38']}>
      <Routes><Route path="/dosyalar/:caseId" element={<CaseDetailPage />} /></Routes>
    </MemoryRouter>)
    await waitFor(() => expect(screen.getByText('34 API 380')).toBeInTheDocument(), { timeout: 15_000 })
    expect(screen.queryByRole('button', { name: 'İşçilik' })).not.toBeInTheDocument()
    expect(window.sessionStorage.getItem('hasarbotu-active-case-tab')).toBe('Özet')
    expect(screen.queryByRole('button', { name: 'Ağır Hasar' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Değer Kaybı' })).toBeInTheDocument()
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes('/labor'))).toBe(false)
  })

  it.each([
    ['?tab=pert&ref=old#dosya', 'overview', 'Özet'],
    ['/agir-hasar?ref=old#dosya', 'overview', 'Özet'],
    ['?tab=Evrak%20ve%20Foto%C4%9Fraf&ref=old#dosya', 'documents', 'Evrak'],
    ['/photos?ref=old#dosya', 'documents', 'Evrak'],
  ])('eski bağlantıyı aynı dosyanın geçerli sekmesine yönlendirir (%s)', async (suffix, tab, label) => {
    window.localStorage.setItem(DATA_SOURCE_STORAGE_KEY, 'api')
    window.sessionStorage.setItem('hasarbotu-active-case-tab', 'Operasyon')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => Response.json(
      String(input).includes('case-closed-38?') ? { case: CLOSED_CASE }
        : { items: [], pageInfo: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0 } },
    ))
    render(<MemoryRouter initialEntries={[`/dosyalar/case-closed-38${suffix}`]}>
      <CurrentLocation />
      <Routes>
        <Route path="/dosyalar/:caseId" element={<CaseDetailPage />} />
        <Route path="/dosyalar/:caseId/agir-hasar" element={<CaseDetailPage legacyTab="overview" />} />
        <Route path="/dosyalar/:caseId/photos" element={<CaseDetailPage legacyTab="documents" />} />
      </Routes>
    </MemoryRouter>)
    expect(await screen.findByRole('button', { name: label })).toHaveClass('is-active')
    const url = new URL(screen.getByLabelText('Geçerli dosya bağlantısı').textContent, 'https://example.test')
    expect(url.pathname).toBe('/dosyalar/case-closed-38')
    expect(url.searchParams.get('tab')).toBe(tab)
    expect(url.searchParams.get('ref')).toBe('old')
    expect(url.hash).toBe('#dosya')
  })

  it('kapalı eski dosyanın kayıtlı evrak klasörünü merkezi API üzerinden salt okunur açar', async () => {
    window.localStorage.setItem(DATA_SOURCE_STORAGE_KEY, 'api')
    const explorer = '/api/v1/cases/case-closed-38/documents/explorer'
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(String(input), 'https://example.test')
      if (url.pathname === explorer) return Response.json({
        kind: 'listed', rootName: '34 API 380', locationVersion: 4,
        entries: [{ kind: 'file', name: 'Tutanak.txt', size: 14, modifiedAt: null }],
      })
      if (url.pathname === `${explorer}/preview`) return Response.json({ kind: 'text', text: 'Tutanak metni' })
      return Response.json(String(input).includes('case-closed-38?') ? { case: CLOSED_CASE }
        : { items: [], pageInfo: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0 } })
    })
    try {
      render(<MemoryRouter initialEntries={['/dosyalar/case-closed-38?tab=documents']}>
        <Routes><Route path="/dosyalar/:caseId" element={<CaseDetailPage />} /></Routes>
      </MemoryRouter>)
      const heading = await screen.findByRole('heading', { name: 'Genel Evrak' })
      const section = within(heading.closest('section')!)
      await userEvent.click(await section.findByRole('button', { name: 'Tutanak.txt' }))
      expect(await section.findByText('Tutanak metni')).toBeVisible()
      expect(section.queryByRole('button', { name: 'Dosya ekle' })).not.toBeInTheDocument()
      expect(fetchSpy).toHaveBeenCalledWith(`${explorer}/preview?path=%5B%22Tutanak.txt%22%5D&version=4`, expect.anything())
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('mevcut kapanış ücreti akışını doğrudan açar ve dosya sekmesine eklemez', async () => {
    window.localStorage.setItem(DATA_SOURCE_STORAGE_KEY, 'api')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const url = String(input)
      if (url.endsWith('/fee')) return Response.json({ error: 'forbidden' }, { status: 403 })
      return Response.json(url.includes('case-closed-38?') ? { case: CLOSED_CASE } : { items: [] })
    })
    render(<MemoryRouter initialEntries={['/dosyalar/case-closed-38?tab=fees']}>
      <Routes><Route path="/dosyalar/:caseId" element={<CaseDetailPage />} /></Routes>
    </MemoryRouter>)
    expect(await screen.findByText('Bu işlem için yetkiniz yok.')).toBeInTheDocument()
    expect(within(screen.getByRole('navigation', { name: 'Dosya modülleri' })).queryByRole('button', { name: 'Raporlar ve Ücretler' })).not.toBeInTheDocument()
    expect(fetchSpy).toHaveBeenCalledWith('/api/v1/cases/case-closed-38/fee', expect.anything())
  })

  it('kapali case listede olmasa bile detail endpointinden acilir ve bagli olmayan modullerde mock gostermez', async () => {
    window.localStorage.setItem(DATA_SOURCE_STORAGE_KEY, 'api')
    window.sessionStorage.setItem('hasarbotu-active-case-tab', 'Geçmiş')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL) => {
      const url = String(input)
      const body = url.endsWith('/api/v1/cases/case-closed-38?includeLegacyReferences=true&includeEksist=true&includeServiceDetails=true&includeNumberHistory=true')
        ? { case: { ...CLOSED_CASE, officeCaseNumber: '2027/2', numberHistory: [{
          changedAt: '2027-01-03T10:12:00.000Z', previousInsurer: 'Ada Sigorta', previousNumber: '2027/1', newInsurer: 'Güven Sigorta', newNumber: '2027/2',
        }] } }
        : url.endsWith('/operations') ? { caseId: CLOSED_CASE.id, asOfDate: '2026-09-22', notes: [], tasks: [], followUpHistory: [], permissions: { canWrite: false, canCompleteTasks: false } }
        : { items: [], pageInfo: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0 } }
      return { ok: true, status: 200, json: async () => body } as Response
    }) as typeof fetch)

    render(
      <MemoryRouter initialEntries={['/dosyalar/case-closed-38']}>
        <Routes>
          <Route path="/dosyalar/:caseId" element={<CaseDetailPage />} />
        </Routes>
      </MemoryRouter>,
    )

    // Contracts paketi büyüdükçe ilk dinamik import + Zod şema kurulumu 1 sn'lik
    // varsayılanı aşabiliyor; kapı süreye değil gerçek yükleme sonucuna bakmalı.
    await waitFor(() => expect(screen.getByText('34 API 380')).toBeInTheDocument(), { timeout: 15_000 })
    expect(await screen.findByText('Henüz not veya görüşme kaydı yok.')).toBeInTheDocument()
    expect(screen.getByText('Kapalı dosya salt okunurdur.')).toBeInTheDocument()
    expect(screen.getByText('Ada Sigorta · 2027/1 → Güven Sigorta · 2027/2')).toBeVisible()
    expect(screen.queryByText('Dosya Asistanı')).not.toBeInTheDocument()
    expect(screen.queryByText('Servis görüşmesi notu eklendi')).not.toBeInTheDocument()
    expect(fetchSpy).toHaveBeenCalledWith('/api/v1/cases/case-closed-38?includeLegacyReferences=true&includeEksist=true&includeServiceDetails=true&includeNumberHistory=true', expect.anything())
  })

  it('yerel case override, dosya sunucuda yeniden yüklenip sürüm değiştiğinde mutabakatla geri gelmez', async () => {
    // Regresyon (HB-2026-096 madde 4): override eskiden efektle bir sonraki
    // tikte sıfırlanıyordu; RENDER sırasında türetilen anahtar (`caseId#version`)
    // artık sürüm değiştiği ANDA aynı render'da düşer. Bu test, düzenleme ile
    // uygulanan yerel override'ın "Tek Dosyayı Yenile" sunucudan farklı bir
    // sürüm getirdiğinde eski override'a değil TAZE sunucu verisine dönüştüğünü
    // doğrudan doğrular.
    window.localStorage.setItem(DATA_SOURCE_STORAGE_KEY, 'api')
    window.sessionStorage.setItem('hasarbotu-active-case-tab', 'Geçmiş')
    const CASE_ID = 'case-fail-closed-1'
    const base = {
      id: CASE_ID,
      caseType: 'traffic' as const,
      officeCaseNumber: '2026/9001',
      notificationFormNumber: null,
      insurerClaimNumber: null,
      plate: '34 FCB 900',
      status: 'open' as const,
      responsibleUserId: null,
      expertUserId: null,
      serviceId: null,
      serviceProfile: null,
      insurerId: null,
      followUpDate: null,
      lossDate: '2026-07-10',
      notificationDate: '2026-07-11',
      lastInterventionAt: '2026-07-16T09:00:00.000Z',
      createdAt: '2026-07-11T08:00:00.000Z',
      updatedAt: '2026-07-16T09:00:00.000Z',
    }
    const initialDto = { ...base, stage: 'new_notification' as const, version: 4 }
    const patchedDto = { ...base, stage: 'under_repair' as const, version: 4 }
    const refreshedDto = { ...base, stage: 'parts_and_labor' as const, version: 6 }
    let getCallCount = 0
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (method === 'PATCH' && url.endsWith(`/api/v1/cases/${CASE_ID}`)) {
        return { ok: true, status: 200, json: async () => ({ case: patchedDto }) } as Response
      }
      if (url.endsWith(`/api/v1/cases/${CASE_ID}?includeLegacyReferences=true&includeEksist=true&includeServiceDetails=true&includeNumberHistory=true`)) {
        getCallCount += 1
        const body = {
          ...(getCallCount === 1 ? initialDto : refreshedDto),
          legacyReferences: { responsibleNames: [], expertNames: [], serviceNames: [] },
        }
        return { ok: true, status: 200, json: async () => ({ case: body }) } as Response
      }
      return { ok: true, status: 200, json: async () => ({ items: [], pageInfo: { page: 1, pageSize: 100, totalItems: 0, totalPages: 0 } }) } as Response
    }) as typeof fetch)

    const sessionValue: SessionContextValue = {
      mode: 'api',
      status: 'authenticated',
      user: { id: 'user-1', organizationId: 'org-1', email: 'eksper@office.example', displayName: 'Eksper', roles: ['expert'] },
      notice: null,
      login: vi.fn(),
      logout: vi.fn(),
      reportUnauthorized: vi.fn(),
    }
    const user = userEvent.setup()
    render(
      <SessionContext.Provider value={sessionValue}>
        <MemoryRouter initialEntries={[`/dosyalar/${CASE_ID}`]}>
          <Routes>
            <Route path="/dosyalar/:caseId" element={<CaseDetailPage />} />
          </Routes>
        </MemoryRouter>
      </SessionContext.Provider>,
    )

    await waitFor(() => expect(screen.getByText('34 FCB 900')).toBeInTheDocument(), { timeout: 15_000 })
    expect(screen.getByText('Yeni İhbar')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Temel Bilgileri Düzenle' }))
    await screen.findByRole('dialog', { name: 'Temel Dosya Bilgilerini Düzenle' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Değişiklikleri Kaydet' })).toBeEnabled())
    await user.selectOptions(screen.getByLabelText('Aşama'), 'under_repair')
    await user.click(screen.getByRole('button', { name: 'Değişiklikleri Kaydet' }))

    // Yerel override uygulanır: header AYNI render'da (sunucu yenilenmeden) yeni değeri gösterir.
    await waitFor(() => expect(screen.getByText('Onarımda')).toBeInTheDocument())
    expect(screen.queryByRole('dialog', { name: 'Temel Dosya Bilgilerini Düzenle' })).not.toBeInTheDocument()

    const getCallsBeforeReload = getCallCount
    await user.click(screen.getByRole('button', { name: 'Tek Dosyayı Yenile' }))
    await waitFor(() => expect(getCallCount).toBeGreaterThan(getCallsBeforeReload))

    // Sürüm 4 -> 6 sunucudan geldiği anda override anahtarı uyuşmaz ve düşer;
    // ekran bayat "Onarımda" override'ını değil taze sunucu aşamasını gösterir.
    await waitFor(() => expect(screen.getByText('Parça Referans Kodları İstenildi')).toBeInTheDocument())
    expect(screen.queryByText('Onarımda')).not.toBeInTheDocument()
    expect(fetchSpy).toHaveBeenCalledWith(`/api/v1/cases/${CASE_ID}`, expect.objectContaining({ method: 'PATCH' }))
  })
})
