import { afterEach,describe,expect,it,vi } from 'vitest'
import { act,cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import type { TrackingSnapshot } from '@hasarbotu/contracts'
import { TrackingWorkspace } from './TrackingWorkspace'
import { TrackingPopup } from './TrackingPopup'

const base: TrackingSnapshot = { tramer: [],documents: [],notifications: [],mailConnections: [],reviews: [],users: [],history: [],services: [],canManage: false,googleEnabled: false,automaticSbmEnabled: false }
afterEach(() => { cleanup();vi.restoreAllMocks() })
function install(data: TrackingSnapshot) {
  return vi.spyOn(globalThis,'fetch').mockImplementation(async (_url,options) => options?.method === 'POST' ? new Response(null,{ status: 204 }) : Response.json(data))
}
function pendingDocument(id: string,overrides: Partial<TrackingSnapshot['documents'][number]> = {}): TrackingSnapshot['documents'][number] {
  return { id,caseId: 'case',plate: '34 TEST 123',officeNumber: '1',fileName: `${id}.pdf`,relativePath: `case/${id}.pdf`,status: 'pending',documentType: null,observedAt: new Date().toISOString(),canReview: true,...overrides }
}
describe('tracking screens',() => {
  it('ignores a late background snapshot after a newer manual refresh', async () => {
    const data = { ...base, documents: [pendingDocument('latest')] }
    let finish!: (response: Response) => void
    const fetch = install(data).mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve }))
    render(<MemoryRouter><TrackingWorkspace caseId="case" view="documents" /></MemoryRouter>)
    await userEvent.click(screen.getByRole('button', { name: 'Yenile' }))
    await screen.findByText('latest.pdf')
    expect(fetch.mock.calls[0]![1]?.signal?.aborted).toBe(true)
    await act(async () => { finish(Response.json(base)) })
    expect(screen.getByText('latest.pdf')).toBeInTheDocument()
  })
  it('explains conflicting email headers and requires an explicit reviewed result',async () => {
    const data = structuredClone(base)
    data.canManage = true
    data.reviews = [{ id: 'header-review',applicationNumber: '001',resultText: 'Sentetik SBM sonucu',reason: 'ambiguous_headers',email: 'sbm@example.test',receivedAt: new Date().toISOString(),resultStatus: null }]
    const fetch = install(data)
    render(<MemoryRouter><TrackingWorkspace /></MemoryRouter>)
    await userEvent.click(await screen.findByRole('button',{ name: /E-posta kontrolü/ }))
    expect((await screen.findAllByText('E-posta başlıkları çelişkili; kontrol gerekiyor')).length).toBeGreaterThan(0)
    expect(screen.getByRole('button',{ name: 'Doğruladığım sonucu uygula' })).toBeDisabled()
    expect(fetch.mock.calls.some(([,options]) => options?.method === 'POST')).toBe(false)
  })
  it('refreshes the open case status when a new mailbox notification arrives',async () => {
    const data = structuredClone(base)
    data.tramer = [{ id: 'job',caseId: 'case',plate: '34 TEST 123',officeNumber: '1',assignedUserId: 'operator',assignedName: 'Tramer çalışanı',applicationNumber: '000310',status: 'result_pending',resultText: null,version: 2,canEdit: true }]
    install(data)
    render(<MemoryRouter><TrackingWorkspace caseId="case" /></MemoryRouter>)
    await screen.findByText('Sonuç bekleniyor',{ selector: '.tracking-status' })
    data.tramer[0] = { ...data.tramer[0]!,status: 'completed',resultText: 'Sonuç: Tamamlandı',version: 3 }
    fireEvent(window,new Event('tracking-received'))
    expect(await screen.findByText('Tamamlandı',{ selector: '.tracking-status' })).toBeInTheDocument()
    expect(screen.getByText('Sonuç: Tamamlandı')).toBeInTheDocument()
  })
  it('loads saved files and notifications in batches',async () => {
    const data = structuredClone(base)
    const time = new Date().toISOString()
    data.documents = Array.from({ length: 201 },(_,index) => ({ id: `doc-${index}`,caseId: 'case',plate: '34 TEST 123',officeNumber: '1',fileName: `evrak-${index}.pdf`,relativePath: `case/evrak-${index}.pdf`,status: 'pending',documentType: null,observedAt: time,canReview: true }))
    data.notifications = Array.from({ length: 101 },(_,index) => ({ id: `notice-${index}`,caseId: 'case',plate: '34 TEST 123',officeNumber: '1',title: `Bildirim ${index}`,kind: 'document',createdAt: time,readAt: null,presentedAt: null }))
    const fetch = install(data)
    render(<MemoryRouter><TrackingWorkspace /></MemoryRouter>)
    await screen.findByText('Klasörde algılanan evraklar (201)',{ selector: 'summary' })
    expect(screen.getAllByText(/^evrak-\d+\.pdf$/,{ selector: 'strong' })).toHaveLength(100)
    expect(screen.queryByText('evrak-100.pdf',{ selector: 'strong' })).not.toBeInTheDocument()
    expect(screen.queryByText('Bildirim 100',{ selector: 'strong' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByText('Daha fazla evrak göster (101 kalan)',{ selector: 'button' }))
    expect(screen.getAllByText(/^evrak-\d+\.pdf$/,{ selector: 'strong' })).toHaveLength(200)
    expect(screen.getByText('evrak-100.pdf',{ selector: 'strong' })).toBeInTheDocument()
    await userEvent.click(screen.getByText('Daha fazla evrak göster (1 kalan)',{ selector: 'button' }))
    expect(screen.getAllByText(/^evrak-\d+\.pdf$/,{ selector: 'strong' })).toHaveLength(201)
    expect(screen.getByText('evrak-200.pdf',{ selector: 'strong' })).toBeInTheDocument()
    expect(screen.queryByText(/Daha fazla evrak/,{ selector: 'button' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByText('Daha fazla bildirim göster (1 kalan)',{ selector: 'button' }))
    expect(screen.getByText('Bildirim 100',{ selector: 'strong' })).toBeInTheDocument()
    expect(screen.getAllByText(/^Bildirim \d+$/,{ selector: 'strong' })).toHaveLength(101)
    expect(fetch.mock.calls.every(([,options]) => options?.method !== 'POST')).toBe(true)
  })

  it('keeps the application alive when the popup response is malformed',async () => {
    vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({}))
    render(<MemoryRouter><TrackingPopup /></MemoryRouter>)
    expect(await screen.findByText('Yeni bildirimler alınamıyor.')).toBeInTheDocument()
  })
  it('submits a long number as exact text, then renders the server result',async () => {
    const data = structuredClone(base)
    data.tramer = [{ id: 'job',caseId: 'case',plate: '34 TEST 123',officeNumber: '1',assignedUserId: 'operator',assignedName: 'Tramer çalışanı',applicationNumber: null,status: 'entry_pending',resultText: null,version: 1,canEdit: true }]
    const fetch = install(data)
    render(<MemoryRouter><TrackingWorkspace caseId="case" /></MemoryRouter>)
    const field = await screen.findByLabelText('SBM başvuru numarası')
    await userEvent.type(field,'00012345678901234567890')
    await userEvent.click(screen.getByRole('button',{ name: 'Numarayı kaydet' }))
    await waitFor(() => expect(fetch.mock.calls.some(([url,options]) => String(url).endsWith('/tramer') && options?.body === JSON.stringify({ action: 'number',applicationNumber: '00012345678901234567890',expectedVersion: 1 }))).toBe(true))
    expect(screen.getByRole('link',{ name: '34 TEST 123 · 1' })).toHaveAttribute('href','/dosyalar/case')
  })
  it('lists saved documents without exposing a status or requesting approval', async () => {
    const data = structuredClone(base)
    data.documents = [pendingDocument('yeni'), pendingDocument('eski', { status: 'approved', canReview: false })]
    const fetch = install(data)
    render(<MemoryRouter><TrackingWorkspace caseId="case" view="documents" /></MemoryRouter>)
    expect(await screen.findByText('yeni.pdf')).toBeVisible()
    expect(screen.getByText('eski.pdf')).toBeVisible()
    expect(screen.queryByText(/Kontrol bekliyor|Onaylandı|Reddedildi/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Kontrol ettim|Uygun değil|Hepsini uygun/ })).not.toBeInTheDocument()
    expect(fetch.mock.calls.every(([, options]) => options?.method !== 'POST')).toBe(true)
  })

  it('saves an optional document type correction without an approval command', async () => {
    const data = structuredClone(base)
    data.documents = [pendingDocument('poliçe'), pendingDocument('readonly', { canReview: false })]
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
      if (options?.method !== 'POST') return Response.json(data)
      data.documents[0] = { ...data.documents[0]!, documentType: 'victim_traffic_policy' }
      return new Response(null, { status: 204 })
    })
    render(<MemoryRouter><TrackingWorkspace caseId="case" view="documents" /></MemoryRouter>)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Evrak türünü düzenle' }))
    await user.selectOptions(screen.getByLabelText('Evrak türü'), 'victim_traffic_policy')
    await user.click(screen.getByRole('button', { name: 'Türü kaydet' }))
    expect(await screen.findByText('Mağdur trafik poliçesi')).toBeVisible()
    const posts = fetch.mock.calls.filter(([, options]) => options?.method === 'POST')
    expect(posts).toHaveLength(1)
    expect(String(posts[0]![0])).toBe('/api/v1/tracking/documents/poli%C3%A7e/classify')
    expect(JSON.parse(String(posts[0]![1]?.body))).toEqual({ documentType: 'victim_traffic_policy' })
  })
  it('hides mutation controls for users without permission',async () => {
    const data = structuredClone(base)
    data.tramer = [{ id: 'job',caseId: 'case',plate: '34 TEST 123',officeNumber: '1',assignedUserId: 'operator',assignedName: 'Diğer çalışan',applicationNumber: null,status: 'entry_pending',resultText: null,version: 1,canEdit: false }]
    install(data)
    render(<MemoryRouter><TrackingWorkspace caseId="case" /></MemoryRouter>)
    await screen.findByText('Giriş bekleniyor',{ selector: '.tracking-status' })
    expect(screen.queryByRole('button',{ name: 'Numarayı kaydet' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button',{ name: 'Tramer sorumlusunu ata' })).not.toBeInTheDocument()
  })
  it('shows persistent popup and dismisses it without marking the notification read',async () => {
    const fetch = vi.spyOn(globalThis,'fetch').mockImplementation(async (_url,options) => options?.method === 'POST' ? new Response(null,{ status: 204 }) : Response.json({ notifications: [{ id: 'notice',caseId: 'case',plate: '34 TEST 123',title: 'Evrak eklendi: rapor.pdf' }] }))
    render(<MemoryRouter><TrackingPopup /></MemoryRouter>)
    await screen.findByText('Evrak eklendi: rapor.pdf')
    expect(screen.getByText('34 TEST 123')).toBeInTheDocument()
    expect(screen.getByRole('link',{ name: 'Dosyayı aç' })).toHaveAttribute('href','/dosyalar/case')
    await userEvent.click(screen.getByRole('button',{ name: 'Uyarıyı kapat' }))
    await waitFor(() => expect(screen.queryByLabelText('Yeni bildirim')).not.toBeInTheDocument())
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/notifications/dismiss'))).toBe(true)
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/notice/read'))).toBe(false)
  })
})
