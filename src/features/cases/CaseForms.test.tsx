import { describe, expect, it, vi } from 'vitest'
import { localDateSchema } from '@hasarbotu/contracts'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import type { SessionUser } from '../../data/authPort'
import { CaseCommandError, type CaseCommandPort, type CaseCreateInput, type CaseUpdateInput } from '../../data/commandPort'
import type { CaseReferenceDataPort } from '../../data/ports'
import type { CaseRecord } from '../../types/case'
import { CaseCreateModal } from './CaseCreateModal'
import { CaseEditModal } from './CaseEditModal'

const USER: SessionUser = {
  id: 'user-current',
  organizationId: 'org-1',
  email: 'operator@example.test',
  displayName: 'Operatör Kullanıcı',
  roles: ['case_manager'],
}

const REFERENCES: CaseReferenceDataPort = {
  getCaseReferences: async () => ({
    insurers: [{ id: 'insurer-1', name: 'Güven Sigorta' }],
    services: [{ id: 'service-1', name: 'Merkez Servis', serviceType: 'private', isActive: true, agreement: {
      status: 'eligible', agreementStatus: 'agreed', serviceType: 'private', operation: 'closure_documents',
      evaluationDate: '2026-07-10', dateSource: 'loss_date', isAuthorized: false, isInsurerAgreed: true,
      reason: 'İnsan onaylı aktif anlaşma bulundu.', ruleVersion: '2026.07.14.1', matchedAgreementIds: ['agreement-1'], requiresHumanReview: false,
    } }],
    users: [
      { id: USER.id, displayName: USER.displayName },
      { id: 'user-2', displayName: 'İkinci Kullanıcı' },
    ],
    experts: [{ id: 'expert-1', displayName: 'Uzman Eksper' }],
  }),
}

function record(overrides: Partial<CaseRecord> = {}): CaseRecord {
  return {
    caseId: 'case-created',
    plate: '34 MPA 764',
    officeNumber: '2026/41',
    noticeNumber: 'IHB-1',
    claimNumber: 'HSR-1',
    company: '—',
    type: 'Trafik',
    status: 'Açık',
    stage: 'Yeni İhbar',
    missingDocuments: 0,
    assignee: '—',
    expert: '—',
    service: '—',
    followUp: '—',
    followUpTone: 'normal',
    lastAction: '—',
    vehicle: '—',
    insured: '—',
    estimatedDamage: 0,
    notes: [],
    version: 1,
    workflowStage: 'new_notification',
    responsibleUserId: USER.id,
    serviceId: null,
    insurerId: null,
    followUpDate: null,
    ...overrides,
  }
}

function commandPort(options: {
  create?: (input: CaseCreateInput, key?: string) => Promise<CaseRecord>
  update?: (caseId: string, input: CaseUpdateInput) => Promise<CaseRecord>
} = {}): CaseCommandPort {
  return {
    createCase: options.create ?? vi.fn().mockResolvedValue(record()),
    updateCase: options.update ?? vi.fn().mockResolvedValue(record({ version: 2 })),
  }
}

function CreationResult() {
  const location = useLocation()
  const result = (location.state as { creationResult?: { caseId: string; officeNumber: string } } | null)?.creationResult
  return <div>SONUÇ {result?.officeNumber} {result?.caseId}</div>
}

function renderCreate(port: CaseCommandPort, unauthorized = vi.fn()) {
  return render(
    <MemoryRouter initialEntries={['/dosyalar?yeni=true']}>
      <Routes>
        <Route path="/dosyalar" element={<CaseCreateModal currentUser={USER} onClose={vi.fn()} onUnauthorized={unauthorized} commandPort={port} referencePort={REFERENCES} />} />
        <Route path="/dosyalar/:caseId" element={<CreationResult />} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('CaseCreateModal gerçek API komut akışı', () => {
  it('creates a case with the selected transmission and defaults old records to unknown', async () => {
    const create = vi.fn().mockResolvedValue(record({ transmission: 'semi_automatic' }))
    renderCreate(commandPort({ create }))
    const user = userEvent.setup()
    expect(screen.getByLabelText('Vites')).toHaveValue('unknown')
    await user.type(screen.getByLabelText('Plaka *'), '34 TST 567')
    await user.selectOptions(screen.getByLabelText('Vites'), 'semi_automatic')
    await user.click(screen.getByRole('button', { name: 'Dosyayı Oluştur' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ transmission: 'semi_automatic' }), expect.any(String)))
  })
  it('creates a manual casco with searchable free-text service and editable contacts', async () => {
    const create = vi.fn().mockResolvedValue(record())
    renderCreate(commandPort({ create }))
    const user = userEvent.setup()
    await screen.findByRole('option', { name: 'Uzman Eksper' })
    await user.selectOptions(screen.getByLabelText('Dosya türü *'), 'casco')
    await user.type(screen.getByLabelText('Plaka *'), '34 TST 567')
    await user.type(screen.getByLabelText('İhbar e-postası (isteğe bağlı)'), 'Servis Adı: Manual Repair\nServis Telefonu: 0212 555 10 10\nServis Adresi: Email Street')
    await user.click(screen.getByRole('button', { name: 'Servis bilgilerini öner' }))
    expect(screen.getByLabelText('Servis adı')).toHaveValue('Manual Repair')
    await user.clear(screen.getByLabelText('Servis telefonu'))
    await user.type(screen.getByLabelText('Servis telefonu'), '0216 555 20 20')
    await user.click(screen.getByRole('button', { name: 'Dosyayı Oluştur' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ caseType: 'casco', serviceDetails: { name: 'Manual Repair', phone: '0216 555 20 20', address: 'Email Street' } }), expect.any(String)))
    expect(create.mock.calls[0]![0]).not.toHaveProperty('serviceId')
  })
  it('Kapanışa Hazır aşamasıyla açık dosya oluşturur', async () => {
    const create = vi.fn().mockResolvedValue(record({ workflowStage: 'ready_to_close', stage: 'Kapanışa Hazır' }))
    renderCreate(commandPort({ create }))
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Plaka *'), '34mpa764')
    await user.selectOptions(screen.getByLabelText('İlk aşama *'), 'ready_to_close')
    expect(screen.queryByRole('option', { name: 'Kapanış' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Dosyayı Oluştur' }))
    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ workflowStage: 'ready_to_close' }), expect.any(String)))
    expect(await screen.findByText('SONUÇ 2026/41 case-created')).toBeInTheDocument()
  })
  it.each([
    ['Trafik', 'traffic'],
    ['Kasko', 'casco'],
  ] as const)('%s dosyası oluşturur; plakayı normalize eder ve backend sonucuna yönlenir', async (label, wireType) => {
    const create = vi.fn().mockResolvedValue(record({ type: label, plate: '34 MPA 764' }))
    renderCreate(commandPort({ create }))
    const user = userEvent.setup()
    await user.selectOptions(screen.getByLabelText('Dosya türü *'), label)
    await user.type(screen.getByLabelText('Plaka *'), '34mpa764')
    await user.click(screen.getByRole('button', { name: 'Dosyayı Oluştur' }))

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1))
    expect(create.mock.calls[0]?.[0]).toMatchObject({ caseType: wireType, plate: '34 MPA 764' })
    expect(create.mock.calls[0]?.[1]).toEqual(expect.any(String))
    expect(await screen.findByText('SONUÇ 2026/41 case-created')).toBeInTheDocument()
  })

  it('aynı payload yeniden denendiğinde kararlı Idempotency-Key kullanır; çift gönderimi engeller', async () => {
    let resolveFirst: ((value: CaseRecord) => void) | undefined
    const pending = new Promise<CaseRecord>((resolve) => { resolveFirst = resolve })
    const create = vi.fn().mockReturnValue(pending)
    renderCreate(commandPort({ create }))
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Plaka *'), '06abc123')
    await user.dblClick(screen.getByRole('button', { name: 'Dosyayı Oluştur' }))
    expect(create).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Kaydediliyor…' })).toBeDisabled()
    resolveFirst?.(record())
    await screen.findByText(/SONUÇ/)

    const keys: string[] = []
    let call = 0
    const retrying = vi.fn(async (_input: CaseCreateInput, key?: string) => {
      keys.push(key ?? '')
      call += 1
      if (call === 1) throw new CaseCommandError('unavailable', 'network')
      return record()
    })
    renderCreate(commandPort({ create: retrying }))
    await user.type(screen.getAllByLabelText('Plaka *')[0] as HTMLInputElement, '34aaa111')
    await user.click(screen.getAllByRole('button', { name: 'Dosyayı Oluştur' })[0] as HTMLButtonElement)
    await screen.findByRole('alert')
    await user.click(screen.getAllByRole('button', { name: 'Dosyayı Oluştur' })[0] as HTMLButtonElement)
    await waitFor(() => expect(retrying).toHaveBeenCalledTimes(2))
    expect(keys[0]).toBe(keys[1])
  })

  it('backend validation hatasını alan bazlı ve teknik ayrıntısız gösterir', async () => {
    const create = vi.fn().mockRejectedValue(new CaseCommandError('validation', 'SQL stack secret', [
      { path: 'plate', code: 'invalid_plate_number' },
    ]))
    renderCreate(commandPort({ create }))
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Plaka *'), 'AB')
    await user.click(screen.getByRole('button', { name: 'Dosyayı Oluştur' }))
    expect(await screen.findByText('Geçerli bir plaka girin.')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Bazı alanlar kabul edilmedi')
    expect(screen.queryByText(/SQL|stack|secret/i)).not.toBeInTheDocument()
  })

  it('401 global login akışını tetikler; ağ/5xx hatasında mock sonuç üretmez', async () => {
    const unauthorized = vi.fn()
    renderCreate(commandPort({ create: vi.fn().mockRejectedValue(new CaseCommandError('unauthorized', 'raw')) }), unauthorized)
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Plaka *'), '34bbb222')
    await user.click(screen.getByRole('button', { name: 'Dosyayı Oluştur' }))
    await waitFor(() => expect(unauthorized).toHaveBeenCalledTimes(1))
    expect(screen.getByRole('alert')).toHaveTextContent('Oturumunuz sona erdi')
    expect(screen.queryByText(/Mock analiz/)).not.toBeInTheDocument()
  })

  it('eksper ve LocalDate alanlarını gerçek referans modeliyle sunar', async () => {
    renderCreate(commandPort())
    expect(await screen.findByRole('option', { name: 'Uzman Eksper' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Merkez Servis · Özel servis · seçili sigorta şirketiyle anlaşmalı' })).toBeInTheDocument()
    await userEvent.setup().selectOptions(screen.getByLabelText('Servis'), 'service-1')
    expect(screen.getByText('Özel servis · İnsan onaylı aktif anlaşma bulundu.')).toBeInTheDocument()
    expect(screen.getByLabelText(/^Hasar tarihi/)).toHaveAttribute('type', 'date')
    expect(screen.getByLabelText(/^İhbar tarihi/)).toHaveAttribute('type', 'date')
  })
})

function renderEdit(port: CaseCommandPort, options: Partial<Parameters<typeof CaseEditModal>[0]> = {}) {
  const props = {
    item: record(),
    currentUser: USER,
    onClose: vi.fn(),
    onUpdated: vi.fn(),
    onReload: vi.fn(),
    onUnauthorized: vi.fn(),
    commandPort: port,
    referencePort: REFERENCES,
    ...options,
  }
  render(<CaseEditModal {...props} />)
  return props
}

describe('CaseEditModal optimistic locking akışı', () => {
  it('prevents edits being silently lost while the current changes are being saved', async () => {
    const update = vi.fn(() => new Promise<CaseRecord>(() => {}))
    renderEdit(commandPort({ update }))
    const user = userEvent.setup()
    await screen.findByRole('option', { name: 'Uzman Eksper' })
    await user.selectOptions(screen.getByLabelText('Aşama'), 'under_repair')
    await user.click(screen.getByRole('button', { name: 'Değişiklikleri Kaydet' }))
    expect(update).toHaveBeenCalledOnce()
    for (const label of ['Aşama', 'Hasar dosya numarası', 'Servis adı', 'Servis telefonu', 'Servis adresi', 'Vites']) {
      expect(screen.getByLabelText(label)).toBeDisabled()
    }
  })
  it('loads the saved transmission and submits its change with the case version', async () => {
    const update = vi.fn().mockResolvedValue(record({ version: 2, transmission: 'automatic' }))
    renderEdit(commandPort({ update }), { item: record({ transmission: 'manual' }) })
    const user = userEvent.setup()
    expect(screen.getByLabelText('Vites')).toHaveValue('manual')
    await user.selectOptions(screen.getByLabelText('Vites'), 'automatic')
    await user.click(screen.getByRole('button', { name: 'Değişiklikleri Kaydet' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith('case-created', { expectedVersion: 1, transmission: 'automatic' }))
  })
  it('reopens manual contacts and preserves them through free-text name corrections', async () => {
    const update = vi.fn().mockResolvedValue(record({ version: 2 }))
    renderEdit(commandPort({ update }), { item: record({ type: 'Kasko', service: 'Saved Repair', serviceDetails: { name: 'Saved Repair', phone: '0212 555 10 10', address: 'Saved Street' } }) })
    await screen.findByRole('option', { name: 'Uzman Eksper' })
    expect(screen.getByLabelText('Servis telefonu')).toHaveValue('0212 555 10 10')
    const user = userEvent.setup()
    await user.clear(screen.getByLabelText('Servis adı'))
    await user.type(screen.getByLabelText('Servis adı'), 'Another Repair')
    expect(screen.getByLabelText('Servis telefonu')).toHaveValue('0212 555 10 10')
    expect(screen.getByLabelText('Servis adresi')).toHaveValue('Saved Street')
    await user.clear(screen.getByLabelText('Servis adresi'))
    await user.type(screen.getByLabelText('Servis adresi'), 'New Street')
    await user.click(screen.getByRole('button', { name: 'Değişiklikleri Kaydet' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith('case-created', { expectedVersion: 1, serviceDetails: { name: 'Another Repair', phone: '0212 555 10 10', address: 'New Street' } }))
  })
  it('keeps imported fields readonly and submits service changes only through the pencil dialog', async () => {
    const eksist = { sourceId: 'source-1', assignmentDate: localDateSchema.parse('2026-09-18'), assignmentDateText: '18.09.2026 09:30:00', insurerName: 'Kaynak Sigorta', expertName: 'Kaynak Eksper', expertLicenseNumber: 'E12345', corporateExpertLicenseNumber: '', serviceName: 'Kaynak Servis', serviceRevised: false, vehicleFields: {} }
    const update = vi.fn().mockResolvedValue(record({ version: 2, eksist: { ...eksist, serviceName: 'Yeni Servis', serviceRevised: true } }))
    renderEdit(commandPort({ update }), { item: record({ eksist }) })
    const user = userEvent.setup()
    for (const label of ['İhbar numarası', 'Eksper', 'Servis']) expect(screen.getByLabelText(label)).toHaveAttribute('readonly')
    await screen.findByRole('option',{ name: 'Güven Sigorta' })
    expect(screen.getByLabelText('Sigorta şirketi')).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Servisi revize et' }))
    await user.clear(screen.getByLabelText('Servis adı'))
    await user.type(screen.getByLabelText('Servis adı'), 'Yeni Servis')
    await user.click(screen.getByRole('button', { name: 'Revizyonu uygula' }))
    expect(update).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Değişiklikleri Kaydet' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith('case-created', { expectedVersion: 1, serviceRevision: { name: 'Yeni Servis' }, serviceDetails: { name: 'Yeni Servis', phone: null, address: null } }))
  })
  it.each([
    ['under_repair', 'Onarımda'],
    ['ready_to_close', 'Kapanışa Hazır'],
  ] as const)('%s aşamasını expectedVersion ile günceller ve server version sonucunu taşır', async (workflowStage, stage) => {
    const update = vi.fn().mockResolvedValue(record({ version: 2, workflowStage, stage }))
    const props = renderEdit(commandPort({ update }))
    const user = userEvent.setup()
    await user.selectOptions(screen.getByLabelText('Aşama'), workflowStage)
    expect(screen.getByLabelText(/^Takip tarihi/)).toHaveAttribute('readonly')
    await user.click(screen.getByRole('button', { name: 'Değişiklikleri Kaydet' }))

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    expect(update).toHaveBeenCalledWith('case-created', expect.objectContaining({
      expectedVersion: 1,
      workflowStage,
    }))
    expect(update.mock.calls[0]![1]).not.toHaveProperty('followUpDate')
    expect(props.onUpdated).toHaveBeenCalledWith(expect.objectContaining({ version: 2 }))
  })

  it('plaka, ofis numarası ve lifecycle alanlarını değiştirilemez gösterir', () => {
    renderEdit(commandPort())
    for (const label of ['Plaka', 'Ofis dosya numarası', 'Dosya durumu']) {
      expect(screen.getByLabelText(label)).toHaveAttribute('readonly')
    }
    expect(screen.queryByRole('button', { name: 'Dosyayı Kapat' })).not.toBeInTheDocument()
  })
  it('sends a type correction and insurer choice with the existing case version',async () => {
    const update = vi.fn().mockResolvedValue(record({ version: 2,type: 'Kasko',insurerId: 'insurer-1' }))
    renderEdit(commandPort({ update }))
    const user = userEvent.setup()
    await screen.findByRole('option',{ name: 'Güven Sigorta' })
    await user.selectOptions(screen.getByLabelText('Dosya türü'),'casco')
    await user.selectOptions(screen.getByLabelText('Sigorta şirketi'),'insurer-1')
    expect(screen.queryByText(/geçmişte kalacak/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button',{ name: 'Değişiklikleri Kaydet' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith('case-created',{ expectedVersion: 1,caseType: 'casco',insurerId: 'insurer-1' }))
  })
  it('shows the change of series only while a different insurer is selected from 2027 onwards', async () => {
    renderEdit(commandPort(), { item: record({ officeNumber: '2027/4' }) })
    const user = userEvent.setup()
    await screen.findByRole('option', { name: 'Güven Sigorta' })
    await user.selectOptions(screen.getByLabelText('Sigorta şirketi'), 'insurer-1')
    expect(screen.getByText(/geçmişte kalacak/)).toHaveTextContent('2027/4 geçmişte kalacak ve tekrar kullanılmayacak')
    await user.selectOptions(screen.getByLabelText('Sigorta şirketi'), '')
    expect(screen.queryByText(/geçmişte kalacak/)).not.toBeInTheDocument()
  })

  it('stale expectedVersion 409 çatışmasını açıklar ve yeniden yükleme sunar', async () => {
    const props = renderEdit(commandPort({ update: vi.fn().mockRejectedValue(new CaseCommandError('version_conflict', 'raw stack')) }))
    const user = userEvent.setup()
    await user.selectOptions(screen.getByLabelText('Aşama'), 'under_investigation')
    await user.click(screen.getByRole('button', { name: 'Değişiklikleri Kaydet' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('başka bir işlemle güncellendi')
    expect(screen.queryByText(/raw stack/)).not.toBeInTheDocument()
    await user.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Güncel Veriyi Yükle' }))
    expect(props.onReload).toHaveBeenCalledTimes(1)
  })

  it('tenant dışı referansı alan bazlı güvenli reddeder', async () => {
    const update = vi.fn().mockRejectedValue(new CaseCommandError('unknown_reference', 'foreign tenant SQL', [
      { path: 'serviceId', code: 'unknown_reference' },
    ]))
    renderEdit(commandPort({ update }))
    const user = userEvent.setup()
    await user.selectOptions(await screen.findByLabelText('Servis'), 'service-1')
    await user.click(screen.getByRole('button', { name: 'Değişiklikleri Kaydet' }))
    expect(await screen.findByText('Bu kayıt organizasyonunuzda bulunamadı.')).toBeInTheDocument()
    expect(screen.queryByText(/SQL|foreign tenant/i)).not.toBeInTheDocument()
  })
})
