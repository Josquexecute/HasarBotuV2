import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { LifecycleCommandError, type CaseLifecycleCommandPort, type LifecycleOperationRecord } from '../../data/caseLifecyclePort'
import type { CaseRecord } from '../../types/case'
import { CaseLifecycleModal } from './CaseLifecycleModal'

const item: CaseRecord = {
  caseId: 'case-1', plate: '34 ABC 123', officeNumber: '2026/21', noticeNumber: '—', claimNumber: '—',
  company: '—', type: 'Trafik', status: 'Açık', stage: 'Onarımda', missingDocuments: 0,
  assignee: '—', expert: '—', service: '—', followUp: '—', followUpTone: 'normal', lastAction: '—',
  vehicle: '—', insured: '—', estimatedDamage: 0, notes: [], version: 1, workflowStage: 'under_repair',
  lifecycleStatus: 'open',
}
const portalConfirmation = 'Sigorta şirketi ekranındaki kapanış kontrolleri kullanıcı tarafından onaylandı.'
const planned: LifecycleOperationRecord = {
  id: 'operation-1', caseId: 'case-1', operationType: 'close', status: 'approval_required', version: 1,
  source: { storageRootKey: 'test-root', relativePath: '2026/Temmuz 2026/34ABC123' },
  destination: { storageRootKey: 'test-root', relativePath: '2026/Temmuz 2026/KAPALI TEMMUZ 2026/34ABC123' },
  closeMode: 'with_missing_requirements', reason: portalConfirmation, targetWorkflowStage: 'closed', blockers: [], warnings: [], linkedFileOperation: null,
  failureReasonCode: null, canApprove: true, canCancel: true,
  requirementSummary: { documentRuleVersion: '2026.07.14.1', closureRuleVersion: '2026.07.14.2', serviceEligibility: null, valueLossSummary: {
    status: 'present', reason: 'Onaylı sonuç ve rapor mevcut.', ruleVersion: 'traffic-value-loss-closure/1.0.0',
    requiresHumanReview: false, assessmentVersion: 2, calculationRuleVersion: '2026.07.01.1',
    resultCode: 'calculable', amountMinor: 245_000, reportId: '018f3f4c-89ab-7def-8123-456789abcdef',
    reportGeneratedAt: '2026-07-16T10:00:00.000Z',
  }, missingCount: 0,
    controlRequiredCount: 0, requirements: [{ requirementCode: 'closure.expert_report', sourceType: 'document',
      canonicalType: 'expert_report', status: 'present', reason: 'Doğrulanmış ready metadata.', requiresHumanReview: false }] },
}

async function confirmClosure(user = userEvent.setup()) {
  for (const check of screen.getAllByRole('checkbox')) {
    if (!(check as HTMLInputElement).checked) await user.click(check)
  }
  await user.click(screen.getByRole('button', { name: 'Evet, dosyayı kapat' }))
}

describe('CaseLifecycleModal', () => {
  it('requires explicit portal checks before a single confirmation plans and queues closure', async () => {
    const user = userEvent.setup()
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue(null), readLocationVersion: vi.fn().mockResolvedValue(1),
      planClose: vi.fn().mockResolvedValue(planned), planReopen: vi.fn(),
      approve: vi.fn().mockResolvedValue({ ...planned, status: 'queued', canApprove: false }),
      readOperation: vi.fn(), readCase: vi.fn(),
    }
    render(<CaseLifecycleModal item={item} port={port} onClose={vi.fn()} onUpdated={vi.fn()} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    expect(screen.getByText('Dosyayı kapatmak istiyor musunuz?')).toBeInTheDocument()
    const confirm = await screen.findByRole('button', { name: 'Evet, dosyayı kapat' })
    expect(confirm).toBeDisabled()
    expect(port.planClose).not.toHaveBeenCalled()
    const checks = screen.getAllByRole('checkbox')
    expect(checks.length).toBeGreaterThanOrEqual(4)
    for (const check of checks) await user.click(check)
    await user.dblClick(confirm)
    expect(port.planClose).toHaveBeenCalledTimes(1)
    expect(port.approve).toHaveBeenCalledExactlyOnceWith(item.caseId, planned)
    expect(await screen.findByText('Sırada')).toBeInTheDocument()
  })

  it('lets the user recover when the move completed but the case refresh failed', async () => {
    vi.useFakeTimers()
    const closed = { ...item, lifecycleStatus: 'closed' as const, version: 2 }
    const onUpdated = vi.fn()
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue({ ...planned, status: 'queued', canApprove: false }),
      readLocationVersion: vi.fn(), planClose: vi.fn(), planReopen: vi.fn(), approve: vi.fn(),
      readOperation: vi.fn().mockResolvedValue({ ...planned, status: 'closed', canApprove: false }),
      readCase: vi.fn().mockRejectedValueOnce(new LifecycleCommandError('unavailable', 'offline')).mockResolvedValueOnce(closed),
    }
    const view = render(<CaseLifecycleModal item={item} port={port} onClose={vi.fn()} onUpdated={onUpdated} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    try {
      await act(async () => {})
      await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
      expect(screen.getByRole('alert')).toHaveTextContent('Sunucuya ulaşılamadı')
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Durumu yenile' })) })
      expect(onUpdated).toHaveBeenCalledExactlyOnceWith(closed)
      expect(port.approve).not.toHaveBeenCalled()
    } finally { view.unmount(); vi.useRealTimers() }
  })

  it('shows Kasko blockers before offering a separately justified administrator exception', async () => {
    const blocked = { ...planned, status: 'blocked' as const, closeMode: 'normal' as const, blockers: ['requirements_incomplete'], canApprove: false, canCancel: false,
      requirementSummary: { ...planned.requirementSummary, missingCount: 2, controlRequiredCount: 3 } }
    const reason = 'Yönetici tarafından gerekçelendirilen sentetik istisna'
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue(null), readLocationVersion: vi.fn().mockResolvedValue(1),
      planClose: vi.fn().mockResolvedValueOnce(blocked).mockResolvedValueOnce({ ...planned, reason }), planReopen: vi.fn(),
      approve: vi.fn().mockResolvedValue({ ...planned, status: 'queued', canApprove: false }), readOperation: vi.fn(), readCase: vi.fn(),
    }
    render(<CaseLifecycleModal item={{ ...item, type: 'Kasko' }} canApproveKaskoException port={port} onClose={vi.fn()} onUpdated={vi.fn()} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    for (const checkbox of await screen.findAllByRole('checkbox')) await userEvent.click(checkbox)
    await userEvent.click(screen.getByRole('button', { name: 'Kapanış önizlemesi oluştur' }))
    expect(await screen.findByText('İşlem engellendi')).toBeVisible()
    expect(screen.getByText('2 eksik')).toBeVisible()
    expect(screen.getByText('3 kontrol gerekli')).toBeVisible()
    expect(port.approve).not.toHaveBeenCalled()
    await userEvent.type(screen.getByLabelText('Yönetici istisnası gerekçesi'), reason)
    await userEvent.click(screen.getByRole('button', { name: 'İstisnayı önizle' }))
    expect(await screen.findByText('Yönetici istisnası · ' + reason)).toBeVisible()
    expect(port.planClose).toHaveBeenLastCalledWith(item.caseId, expect.objectContaining({ closeMode: 'with_missing_requirements', reason, kaskoExceptionConfirmed: true }))
    expect(port.approve).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Evet, dosyayı kapat' }))
    expect(port.approve).toHaveBeenCalledOnce()
  })

  it('replaces an unapproved legacy plan only after portal confirmation', async () => {
    const legacy = { ...planned, id: 'legacy', closeMode: 'normal' as const, reason: null }
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn().mockResolvedValue({ ...legacy, status: 'cancelled' }),
      readLatestOperation: vi.fn().mockResolvedValue(legacy), readLocationVersion: vi.fn().mockResolvedValue(1),
      planClose: vi.fn().mockResolvedValue(planned), planReopen: vi.fn(),
      approve: vi.fn().mockResolvedValue({ ...planned, status: 'queued', canApprove: false }),
      readOperation: vi.fn(), readCase: vi.fn(),
    }
    render(<CaseLifecycleModal item={item} port={port} onClose={vi.fn()} onUpdated={vi.fn()} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    await screen.findByText('Onay bekliyor')
    expect(port.cancel).not.toHaveBeenCalled()
    expect(port.approve).not.toHaveBeenCalled()
    await confirmClosure()
    expect(port.cancel).toHaveBeenCalledExactlyOnceWith(item.caseId, legacy)
    expect(port.planClose).toHaveBeenCalledExactlyOnceWith(item.caseId, {
      expectedCaseVersion: 1, expectedLocationVersion: 1, closeMode: 'with_missing_requirements', reason: portalConfirmation,
    })
    expect(port.approve).toHaveBeenCalledExactlyOnceWith(item.caseId, planned)
  })

  it('reconnects to a queued move when its approval response was lost', async () => {
    const queued = { ...planned, status: 'queued' as const, version: 2, canApprove: false, canCancel: false }
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(queued),
      readLocationVersion: vi.fn().mockResolvedValue(1), planClose: vi.fn().mockResolvedValue(planned), planReopen: vi.fn(),
      approve: vi.fn().mockRejectedValue(new LifecycleCommandError('unavailable', 'offline')),
      readOperation: vi.fn(), readCase: vi.fn(),
    }
    render(<CaseLifecycleModal item={item} port={port} onClose={vi.fn()} onUpdated={vi.fn()} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    await confirmClosure()
    expect(screen.getByRole('button', { name: 'Evet, dosyayı kapat' })).toBeDisabled()
    await userEvent.click(await screen.findByRole('button', { name: 'Durumu yenile' }))
    expect(await screen.findByText('Sırada')).toBeInTheDocument()
    expect(port.planClose).toHaveBeenCalledOnce()
    expect(port.approve).toHaveBeenCalledOnce()
  })
  it('shows actual lock application names and safe save instructions without closing applications', async () => {
    const operation = { ...planned, status: 'failed' as const, failureReasonCode: 'file_locked', canApprove: true,
      linkedFileOperation: { id: 'file-1', status: 'failed', fileLock: { applications: [{ pid: 1234, name: 'WINWORD' }], truncated: false } } }
    const port: CaseLifecycleCommandPort = { cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue(operation), readLocationVersion: vi.fn(), planClose: vi.fn(), planReopen: vi.fn(), approve: vi.fn(), readOperation: vi.fn(), readCase: vi.fn() }
    render(<CaseLifecycleModal item={item} port={port} onClose={vi.fn()} onUpdated={vi.fn()} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('WINWORD (PID 1234)')
    expect(alert).toHaveTextContent('Windows taşıma kilidini kaldıramadı')
    expect(port.approve).not.toHaveBeenCalled()
  })
  it.each([
    ['source_evidence_missing', 'taşıma kanıtı yok veya uyuşmuyor'],
    ['source_missing', 'Kaynak klasör bulunamadı'],
    ['destination_exists', 'Hedef klasör zaten var'],
    ['storage_unavailable', 'Depolama bağlantısı mevcut değil'],
    ['destination_manifest_mismatch', 'içerik özeti kaynakla uyuşmuyor'],
    ['unknown_code', 'İşlem tamamlanamadı. Klasör ve işlem kayıtlarını kontrol edin.'],
  ])('explains %s without guessing or retrying a manual recovery', async (failureReasonCode, message) => {
    const operation = { ...planned, status: 'manual_recovery_required' as const, failureReasonCode, canApprove: false, canCancel: false }
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue(operation), readLocationVersion: vi.fn().mockResolvedValue(1),
      planClose: vi.fn(), planReopen: vi.fn(), approve: vi.fn(), readOperation: vi.fn(), readCase: vi.fn(),
    }
    render(<CaseLifecycleModal item={item} port={port} onClose={vi.fn()} onUpdated={vi.fn()} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    expect(await screen.findByText(new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Onayla ve Kapat' })).not.toBeInTheDocument()
    expect(port.approve).not.toHaveBeenCalled()
  })
  it('lets an exhausted move start a fresh closure with current versions and confirmation', async () => {
    const failure = { ...planned, status: 'failed', failureReasonCode: 'access_denied',
      linkedFileOperation: { id: 'file-1', status: 'failed' }, canApprove: true, canCancel: false } as const
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue(failure),readLocationVersion: vi.fn().mockResolvedValue(2),
      readCase: vi.fn().mockResolvedValue({ ...item,version: 2 }),planClose: vi.fn().mockResolvedValue({ ...planned,id: 'fresh' }),
      planReopen: vi.fn(),approve: vi.fn().mockResolvedValue({ ...planned, status: 'queued', canApprove: false }),readOperation: vi.fn(),
    }
    function View() {
      const [current,setCurrent] = useState(item)
      return <CaseLifecycleModal item={current} port={port} onClose={vi.fn()} onUpdated={vi.fn()} onUnauthorized={vi.fn()} onReload={setCurrent} />
    }
    render(<View />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Klasöre erişim izni yok')
    await userEvent.click(screen.getByRole('button', { name: 'Güncel Veriyi Yükle' }))
    await confirmClosure()
    expect(port.planClose).toHaveBeenCalledWith(item.caseId, { expectedCaseVersion: 2, expectedLocationVersion: 2, closeMode: 'with_missing_requirements', reason: portalConfirmation, replaceFailedOperationId: failure.id })
    expect(port.approve).toHaveBeenCalledExactlyOnceWith(item.caseId, expect.objectContaining({ id: 'fresh' }))
  })
  it('reports an expired session when the final case refresh fails', async () => {
    vi.useFakeTimers()
    const onUnauthorized = vi.fn()
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue({ ...planned, status: 'queued', canApprove: false }),
      readLocationVersion: vi.fn(), planClose: vi.fn(), planReopen: vi.fn(), approve: vi.fn(),
      readOperation: vi.fn().mockResolvedValue({ ...planned, status: 'closed', canApprove: false }),
      readCase: vi.fn().mockRejectedValue(new LifecycleCommandError('unauthorized', 'expired request')),
    }
    const view = render(<CaseLifecycleModal item={item} port={port} onClose={vi.fn()} onUpdated={vi.fn()} onUnauthorized={onUnauthorized} onReload={vi.fn()} />)
    try {
      await act(async () => {})
      await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
      expect(onUnauthorized).toHaveBeenCalledOnce()
      expect(screen.getByRole('alert')).toHaveTextContent('Oturumunuz sona erdi')
    } finally { view.unmount(); vi.useRealTimers() }
  })

  it.each(['resolved', 'unauthorized'] as const)('ignores a %s case refresh after the modal closes', async (outcome) => {
    vi.useFakeTimers()
    let resolveCase!: (value: CaseRecord) => void
    let rejectCase!: (error: unknown) => void
    const pendingCase = new Promise<CaseRecord>((resolve, reject) => { resolveCase = resolve; rejectCase = reject })
    const onUpdated = vi.fn(), onUnauthorized = vi.fn()
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue({ ...planned, status: 'queued', canApprove: false }),
      readLocationVersion: vi.fn(), planClose: vi.fn(), planReopen: vi.fn(), approve: vi.fn(),
      readOperation: vi.fn().mockResolvedValue({ ...planned, status: 'closed', canApprove: false }),
      readCase: vi.fn().mockReturnValue(pendingCase),
    }
    const view = render(<CaseLifecycleModal item={item} port={port} onClose={vi.fn()} onUpdated={onUpdated} onUnauthorized={onUnauthorized} onReload={vi.fn()} />)
    try {
      await act(async () => {})
      await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
      expect(port.readCase).toHaveBeenCalledOnce()
      view.unmount()
      await act(async () => {
        if (outcome === 'resolved') resolveCase({ ...item, lifecycleStatus: 'closed' })
        else rejectCase(new LifecycleCommandError('unauthorized', 'expired request'))
      })
      expect(onUpdated).not.toHaveBeenCalled()
      expect(onUnauthorized).not.toHaveBeenCalled()
    } finally { view.unmount(); vi.useRealTimers() }
  })

  it('restores an existing operation after navigation and keeps tracking it', async () => {
    vi.useFakeTimers()
    const readOperation = vi.fn().mockResolvedValue({ ...planned, status: 'closed', canApprove: false })
    const onUpdated = vi.fn()
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue({ ...planned, status: 'queued', canApprove: false }),
      readLocationVersion: vi.fn(), planClose: vi.fn(), planReopen: vi.fn(), approve: vi.fn(), readOperation,
      readCase: vi.fn().mockResolvedValue({ ...item, lifecycleStatus: 'closed', stage: 'Kapanış', workflowStage: 'closed' }),
    }
    const view = render(<CaseLifecycleModal item={item} port={port} onClose={vi.fn()} onUpdated={onUpdated} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    try {
      await act(async () => {})
      expect(screen.getByText('Sırada')).toBeInTheDocument()
      await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
      expect(screen.getByText('Dosya kapatıldı')).toBeInTheDocument()
      expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({ lifecycleStatus: 'closed' }))
      expect(port.planClose).not.toHaveBeenCalled()
    } finally { view.unmount(); vi.useRealTimers() }
  })

  it('shows cleanup progress without repeatedly refreshing the already closed case', async () => {
    vi.useFakeTimers()
    const closed = { ...item, lifecycleStatus: 'closed' as const, version: 2 }
    const cleanup = { ...planned, status: 'cleanup_pending' as const, canApprove: false, canCancel: false }
    const readOperation = vi.fn().mockResolvedValueOnce(cleanup)
      .mockResolvedValueOnce({ ...cleanup, status: 'closed' })
    const onUpdated = vi.fn()
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue({ ...cleanup, status: 'moving' }),
      readLocationVersion: vi.fn(), planClose: vi.fn(), planReopen: vi.fn(), approve: vi.fn(),
      readOperation, readCase: vi.fn().mockResolvedValue(closed),
    }
    const view = render(<CaseLifecycleModal item={item} port={port} onClose={vi.fn()} onUpdated={onUpdated} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    try {
      await act(async () => {})
      await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
      expect(screen.getByRole('status')).toHaveTextContent('Klasör temizliği bekleniyor')
      expect(onUpdated).toHaveBeenCalledExactlyOnceWith(closed)
      await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
      expect(screen.getByRole('status')).toHaveTextContent('Dosya kapatıldı')
      expect(port.readCase).toHaveBeenCalledOnce()
      expect(onUpdated).toHaveBeenCalledOnce()
    } finally { view.unmount(); vi.useRealTimers() }
  })

  it('resumes a failed operation with its existing identity and entered reason', async () => {
    const failed = { ...planned, status: 'failed' as const, reason: 'Eksikler takip edilecek', closeMode: 'with_missing_requirements' as const, canApprove: true }
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue(failed), readLocationVersion: vi.fn(), planClose: vi.fn(), planReopen: vi.fn(),
      approve: vi.fn().mockResolvedValue({ ...failed, status: 'queued', canApprove: false }), readOperation: vi.fn(), readCase: vi.fn(),
    }
    const view = render(<CaseLifecycleModal item={item} port={port} onClose={vi.fn()} onUpdated={vi.fn()} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Taşımayı Yeniden Dene' }))
    expect(port.approve).toHaveBeenCalledWith(item.caseId, failed)
    expect(port.planClose).not.toHaveBeenCalled()
    view.unmount()
  })

  it.each([
    ['idempotency-key', 'İşlem bilgileri sunucuya eksik ulaştı.'],
    ['reason', 'En az 3 karakterlik bir gerekçe yazın'],
    ['expectedCaseVersion', 'Dosya veya klasör sürümü alınamadı.'],
  ])('explains the rejected %s field and retains the entered reason', async (field, message) => {
    const reason = 'Sigorta şirketi güncelleme istedi.'
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue(null), readLocationVersion: vi.fn().mockResolvedValue(1),
      planClose: vi.fn(),
      planReopen: vi.fn().mockRejectedValue(new LifecycleCommandError('validation', 'Private internal detail', 'validation_error', [field])), approve: vi.fn(), readOperation: vi.fn(), readCase: vi.fn(),
    }
    render(<CaseLifecycleModal item={{ ...item, lifecycleStatus: 'closed' }} port={port} onClose={vi.fn()} onUpdated={vi.fn()} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Gerekçe'), reason)
    await user.click(await screen.findByRole('button', { name: 'Önizleme Oluştur' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByLabelText('Gerekçe')).toHaveValue(reason)
    expect(screen.queryByText('Private internal detail')).not.toBeInTheDocument()
    expect(port.approve).not.toHaveBeenCalled()
  })

  it.each([
    ['case_not_fresh', 'Klasörün güncel kopyası henüz doğrulanamadı'],
    ['case_content_conflict', 'İçerikleri karşılaştır'],
  ])('keeps tracking after one minute and displays the eventual worker failure %s', async (failureReasonCode, message) => {
    vi.useFakeTimers()
    const readOperation = vi.fn().mockResolvedValue({ ...planned, status: 'moving', canApprove: false })
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue(null), readLocationVersion: vi.fn().mockResolvedValue(1), planClose: vi.fn().mockResolvedValue(planned), planReopen: vi.fn(),
      approve: vi.fn().mockResolvedValue({ ...planned, status: 'queued', canApprove: false }), readOperation, readCase: vi.fn(),
    }
    const view = render(<CaseLifecycleModal item={item} port={port} onClose={vi.fn()} onUpdated={vi.fn()} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    try {
      await act(async () => {})
      for (const check of screen.getAllByRole('checkbox')) fireEvent.click(check)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Evet, dosyayı kapat' })) })
      await act(async () => { await vi.advanceTimersByTimeAsync(66_000) })
      const calls = readOperation.mock.calls.length
      await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
      expect(readOperation.mock.calls.length).toBeGreaterThan(calls)
      readOperation.mockResolvedValue({ ...planned, status: 'failed', canApprove: false, failureReasonCode })
      await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
      expect(screen.getByText('İşlem başarısız')).toBeInTheDocument()
      expect(screen.getByRole('alert')).toHaveTextContent(message)
      const completedCalls = readOperation.mock.calls.length
      await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
      expect(readOperation).toHaveBeenCalledTimes(completedCalls)
    } finally { view.unmount(); vi.useRealTimers() }
  })

  it('asks for a new portal confirmation after reloading a stale case',async () => {
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue(null), readLocationVersion: vi.fn().mockResolvedValue(3),
      planClose: vi.fn().mockRejectedValueOnce(new LifecycleCommandError('conflict','synthetic','version_conflict')).mockResolvedValueOnce(planned),
      planReopen: vi.fn(),approve: vi.fn().mockResolvedValue({ ...planned, status: 'queued', canApprove: false }),readOperation: vi.fn(),readCase: vi.fn().mockResolvedValue({ ...item,version: 2 }),
    }
    const onClose = vi.fn()
    function Workspace() {
      const [current,setCurrent] = useState(item)
      return <CaseLifecycleModal item={current} port={port} onClose={onClose} onUpdated={vi.fn()} onUnauthorized={vi.fn()} onReload={setCurrent} />
    }
    render(<Workspace />)
    const user = userEvent.setup()
    await confirmClosure(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('Güncel dosya bilgilerini yükleyin')
    await user.click(screen.getByRole('button',{ name: 'Güncel Veriyi Yükle' }))
    await waitFor(() => expect(port.readCase).toHaveBeenCalledWith(item.caseId))
    expect(screen.getByRole('button', { name: 'Evet, dosyayı kapat' })).toBeDisabled()
    expect(onClose).not.toHaveBeenCalled()
    await confirmClosure(user)
    expect(port.planClose).toHaveBeenLastCalledWith(item.caseId, { expectedCaseVersion: 2, expectedLocationVersion: 3, closeMode: 'with_missing_requirements', reason: portalConfirmation })
    expect(port.approve).toHaveBeenCalledExactlyOnceWith(item.caseId, planned)
  })
  it.each([
    ['lifecycle_stale', 'klasör yapısıyla uyumlu değil'],
    ['file_operation_conflict', 'Önceki klasör işlemi başarısız'],
  ])('explains %s without offering an ineffective status refresh', async (code, message) => {
    const port: CaseLifecycleCommandPort = { cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue(null), readLocationVersion: vi.fn().mockResolvedValue(1),planClose: vi.fn().mockRejectedValue(new LifecycleCommandError('conflict','internal detail',code)),planReopen: vi.fn(),approve: vi.fn().mockResolvedValue({ ...planned, status: 'queued', canApprove: false }),readOperation: vi.fn(),readCase: vi.fn() }
    render(<CaseLifecycleModal item={item} port={port} onClose={vi.fn()} onUpdated={vi.fn()} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    await confirmClosure()
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.queryByRole('button',{ name: 'Durumu yenile' })).not.toBeInTheDocument()
    expect(port.approve).not.toHaveBeenCalled()
    expect(screen.queryByRole('button',{ name: 'Güncel Veriyi Yükle' })).not.toBeInTheDocument()
    expect(screen.queryByText(/başka bir işlemle değişti/)).not.toBeInTheDocument()
  })
  it('refreshes the case from the server and preserves diagnostic details', async () => {
    const user = userEvent.setup()
    const closed = { ...item, status: 'Kapalı' as const, stage: 'Kapanış' as const, lifecycleStatus: 'closed' as const, workflowStage: 'closed' as const, version: 2 }
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue(null), readLocationVersion: vi.fn().mockResolvedValue(1),
      planClose: vi.fn().mockResolvedValue(planned),
      planReopen: vi.fn(),
      approve: vi.fn().mockResolvedValue({ ...planned, status: 'queued', version: 2, canApprove: false }),
      readOperation: vi.fn().mockResolvedValue({ ...planned, status: 'closed', version: 3, canApprove: false }),
      readCase: vi.fn().mockResolvedValue(closed),
    }
    const onUpdated = vi.fn()
    const { rerender } = render(<CaseLifecycleModal item={item} port={port} onClose={vi.fn()} onUpdated={onUpdated} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    await confirmClosure(user)
    await user.click(await screen.findByText('Klasör ve HasarBotu kayıtları'))
    expect(await screen.findByText('2026.07.14.1 · 2026.07.14.2')).toBeInTheDocument()
    expect(screen.getAllByText('Mevcut')).toHaveLength(2)
    expect(screen.getByText('Değer Kaybı Kapanış Özeti')).toBeInTheDocument()
    expect(screen.getByText('Nihai ekspertiz raporu')).toBeInTheDocument()
    expect(screen.getByText('Hesaplanabilir')).toBeInTheDocument()
    expect(screen.queryByText('calculable')).not.toBeInTheDocument()
    expect(screen.getByText(/2\.450,00/)).toBeInTheDocument()
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(closed), { timeout: 2500 })
    expect(port.approve).toHaveBeenCalledTimes(1)
    rerender(<CaseLifecycleModal item={closed} port={port} onClose={vi.fn()} onUpdated={onUpdated} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    expect(screen.getByRole('heading', { name: 'Dosyayı Kapat' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Dosyayı Yeniden Aç' })).not.toBeInTheDocument()
  })

  it('queues closure despite advisory missing HasarBotu records', async () => {
    const user = userEvent.setup()
    const port: CaseLifecycleCommandPort = {
      cancel: vi.fn(), readLatestOperation: vi.fn().mockResolvedValue(null), readLocationVersion: vi.fn().mockResolvedValue(1),
      planClose: vi.fn().mockResolvedValue({ ...planned, warnings: ['closing_with_missing_requirements'],
        requirementSummary: { ...planned.requirementSummary, missingCount: 1 } }),
      planReopen: vi.fn(), approve: vi.fn().mockResolvedValue({ ...planned, status: 'queued', canApprove: false }), readOperation: vi.fn(), readCase: vi.fn(),
    }
    render(<CaseLifecycleModal item={item} port={port} onClose={vi.fn()} onUpdated={vi.fn()} onUnauthorized={vi.fn()} onReload={vi.fn()} />)
    await confirmClosure(user)
    expect(await screen.findByText('Sırada')).toBeInTheDocument()
    expect(port.approve).toHaveBeenCalledExactlyOnceWith(item.caseId, expect.objectContaining({ warnings: ['closing_with_missing_requirements'] }))
  })
})
