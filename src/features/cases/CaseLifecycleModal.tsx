import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ModalFrame } from '../../components/ModalFrame'
import { AlertTriangle, CheckCircle2, LoaderCircle, RefreshCw, X } from 'lucide-react'
import { LifecycleCommandError, createHttpCaseLifecycleCommandAdapter, type CaseLifecycleCommandPort, type LifecycleOperationRecord, type LifecycleOperationStatus } from '../../data/caseLifecyclePort'
import type { CaseRecord, CaseStageCode } from '../../types/case'
import { CASE_STAGE_OPTIONS } from './caseForm'
import { DOCUMENT_LABELS } from './document-labels'
import { CaseClosureChecks } from './CaseClosureChecks'

interface Props {
  readonly item: CaseRecord
  readonly canApproveKaskoException?: boolean
  readonly onClose: () => void
  readonly onUpdated: (item: CaseRecord) => void
  readonly onUnauthorized: () => void
  readonly onReload: (item: CaseRecord) => void
  readonly port?: CaseLifecycleCommandPort
}

const STATUS_LABELS: Readonly<Record<string, string>> = {
  present: 'Mevcut', missing: 'Eksik', control_required: 'Kontrol gerekli', not_applicable: 'Uygulanmaz',
  calculable: 'Hesaplanabilir', no_value_loss: 'Değer kaybı yok',
}
const OPERATION_LABELS: Readonly<Record<LifecycleOperationStatus, string>> = {
  planned: 'Önizleme hazır', blocked: 'İşlem engellendi', approval_required: 'Onay bekliyor',
  approved: 'Onaylandı', queued: 'Sırada', moving: 'Klasör taşınıyor', verifying: 'Dosyalar doğrulanıyor',
  finalizing: 'Tamamlanıyor', closed: 'Dosya kapatıldı', reopened: 'Dosya yeniden açıldı',
  failed: 'İşlem başarısız', stale: 'Önizleme güncel değil', cancelled: 'İptal edildi',
  cleanup_pending: 'Klasör temizliği bekleniyor', manual_recovery_required: 'Kontrol gerekiyor',
}
const TERMINAL = new Set<LifecycleOperationStatus>(['blocked', 'closed', 'reopened', 'failed', 'stale', 'cancelled', 'manual_recovery_required'])
const PORTAL_CONFIRMATION = 'Sigorta şirketi ekranındaki kapanış kontrolleri kullanıcı tarafından onaylandı.'
const EMPTY_CONFIRMATION = { checked: [] as readonly number[], complete: false }

function canTrack(operation: LifecycleOperationRecord) {
  return !TERMINAL.has(operation.status) && !operation.canApprove
}

function hasResult(operation: LifecycleOperationRecord) {
  return operation.status === 'closed' || operation.status === 'reopened' || operation.status === 'cleanup_pending'
}

function failureMessage(operation: LifecycleOperationRecord): string {
  const messages: Record<string, string> = {
    source_missing: 'Kaynak klasör bulunamadı. Klasör konumunu ve depolama bağlantısını yöneticiyle kontrol edin.',
    destination_exists: 'Hedef klasör zaten var. Kaynak ve hedefi yöneticiyle kontrol edin; klasörleri birleştirmeyin.',
    storage_unavailable: 'Depolama bağlantısı mevcut değil. Bağlantı yeniden sağlandıktan sonra klasör erişimini kontrol edin.',
    unknown_root_mapping: 'Depolama konumu bu File Agent üzerinde tanımlı değil. Yönetici yapılandırmayı kontrol etmeli.',
    source_evidence_missing: 'Kaynak klasör işlem sırasında bulunamadı; hedefin bu işleme ait olduğunu doğrulayan taşıma kanıtı yok veya uyuşmuyor. Kaynak, hedef ve işlem kayıtları yönetici tarafından doğrulanmalı. Otomatik yeniden deneme durduruldu.',
    manual_drift_detected: 'Kaynak ve hedef klasörlerin içerikleri farklı. Her iki klasörü koruyun ve yönetici incelemesi isteyin.',
    destination_manifest_mismatch: 'Hedef klasörün dosya sayısı, boyutu veya içerik özeti kaynakla uyuşmuyor. Yönetici bütünlük kontrolü yapmalı.',
    staging_manifest_mismatch: 'Hazırlama alanının içeriği kaynakla uyuşmuyor. Kurtarma kanıtlarını koruyun ve yönetici incelemesi isteyin.',
    ambiguous_filesystem_state: 'Birden fazla klasör veya hazırlama alanı bulundu; güvenli hedef belirlenemedi. Manuel kurtarma gerekiyor.',
    case_changed_after_move: 'Fiziksel taşıma sonrasında dosya kaydı değişti. Kapanış kesinleştirilmedi; klasör ve kayıtlar yönetici tarafından eşleştirilmeli.',
    case_not_fresh: 'Klasörün güncel kopyası henüz doğrulanamadı. pCloud eşitlemesini ve doğrulamayı bekleyin.',
    case_content_conflict: 'pCloud ile sunucudaki dosyalar çakışıyor. Ofis Kontrol’de Plaka ve klasör bölümünden dosyayı bulup İçerikleri karşılaştır seçeneğini kullanın. Farklar giderildikten sonra yeni plan oluşturun.',
    folder_identity_unverified: 'Klasör kimliği doğrulanamadı.',
    kasko_exception_approval_required: 'Gerekçeli yönetici istisnası gerekiyor.',
    snapshot_changed: 'Önceki işlemden sonra dosya veya klasör kaydı değişti. Güncel dosya bilgilerini yükleyin.',
    requirements_changed: 'Önceki işlemden sonra HasarBotu kayıtları değişti. Güncel dosya bilgilerini yükleyin.',
    access_denied: 'Klasöre erişim izni yok veya Windows erişimi engelliyor. Klasör izinlerini ve depolama bağlantısını kontrol edin.',
    file_locked: 'Windows taşıma kilidini kaldıramadı. Listelenen uygulamayı, Explorer önizlemesini veya ilgili klasör penceresini kapatıp taşıma işlemini yeniden deneyin.',
    source_changed_since_plan: 'Klasör içeriği önizlemeden sonra değişti. Güncel verilerle yeniden önizleme oluşturun.',
    source_evidence_mismatch: 'Klasör içeriği önceki taşıma kaydıyla uyuşmuyor. Kaynak ve hedef klasörlerin kontrol edilmesi gerekiyor.',
    source_changed_during_cleanup: 'Taşıma sırasında kaynak içerik değişti. Kaynak kurtarma alanında korundu; kaynak ve hedefi yöneticiyle kontrol edin.',
    source_recreated_during_cleanup: 'Taşıma sırasında kaynak klasör yeniden oluşturuldu. Her iki klasör korundu; yönetici kontrolü gerekiyor.',
    cleanup_recovery_interrupted: 'Kaynak kurtarma alanına alındı ancak doğrulama tamamlanamadı. İşlem kayıtlarını yöneticiyle kontrol edin.',
  }
  const message = messages[operation.failureReasonCode ?? ''] ?? 'İşlem tamamlanamadı. Klasör ve işlem kayıtlarını kontrol edin.'
  const lock = operation.linkedFileOperation?.fileLock
  const applications = lock?.applications.map(app => `${app.name} (PID ${app.pid})`).join(', ')
  const detail = operation.failureReasonCode === 'file_locked'
    ? applications ? `Kilitli öğeyi kullanan uygulamalar: ${applications}.${lock?.truncated ? ' İnceleme sınırlı; başka uygulamalar da olabilir.' : ''}`
      : 'Windows uygulama adını bildirmedi; başka kullanıcı oturumu veya depolama sürücüsü de kilit tutuyor olabilir.'
    : ''
  return `${message} ${detail} ${operation.status === 'queued' ? 'Taşıma tamamlanmadı; sistem yeniden deneyecek.' : operation.status === 'failed' ? 'Güncel verilerle yeni önizleme oluşturabilirsiniz.' : ''}`.trim()
}

function minorCurrency(value: number | null): string {
  return value === null
    ? 'Tutar uygulanmıyor'
    : new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' }).format(value / 100)
}

function safeError(error: unknown, hasOperation: boolean): string {
  if (!(error instanceof LifecycleCommandError)) return 'İşlem güvenli biçimde tamamlanamadı.'
  switch (error.kind) {
    case 'unauthorized': return 'Oturumunuz sona erdi. Yeniden giriş yapın.'
    case 'forbidden': return 'Bu işlem için yönetici, eksper veya dosya sorumlusu rolü gerekir.'
    case 'validation': {
      if (error.fields.includes('idempotency-key')) return 'İşlem bilgileri sunucuya eksik ulaştı. Yeniden önizleme oluşturun; sorun sürerse yöneticinize bildirin.'
      if (error.fields.includes('reason')) return 'En az 3 karakterlik bir gerekçe yazın; 500 karakteri aşmayın.'
      if (error.fields.includes('expectedCaseVersion') || error.fields.includes('expectedLocationVersion')) return 'Dosya veya klasör sürümü alınamadı. Dosyayı yeniden açıp önizlemeyi tekrar oluşturun.'
      return 'Form bilgileri kabul edilmedi. Kapatma seçimini ve gerekçenin 3 ile 500 karakter arasında olduğunu kontrol edin.'
    }
    case 'not_found': return error.code === 'location_required'
      ? 'Dosyaya klasör konumu atanmamış. Dosya bilgileri üzerinden çalışma klasörünü bağlayın.'
      : 'Dosya veya işlem bulunamadı.'
    case 'conflict': {
      if (error.code === 'version_conflict') return 'Dosya başka bir işlemle değişti. Güncel dosya bilgilerini yükleyin.'
      if (error.code === 'file_operation_conflict') return 'Önceki klasör işlemi başarısız olduğu için dosya kilitli. Ofis Kontrol’de Plaka ve klasör bölümünden kaynak ve hedef klasörleri kontrol edin.'
      if (error.code === 'destination_conflict') return 'Hedef klasör başka bir dosya veya işlem tarafından kullanılıyor. Hedef konumu kontrol edin.'
      if (error.code === 'lifecycle_stale') return hasOperation
        ? 'Önizlemeden sonra dosya, evrak veya klasör bilgileri değişmiş. Güncel verilerle yeniden önizleme oluşturun.'
        : 'Dosyanın klasör konumu doğrulanmamış veya kapanış hedefi mevcut klasör yapısıyla uyumlu değil. Klasör konumunu ve ihbar tarihini kontrol edin.'
      if (error.code === 'idempotency_conflict') return 'İşlem anahtarı başka bir istekle çakıştı. Önizlemeyi yeniden oluşturun.'
      return 'Dosyanın açık/kapalı durumu veya devam eden bir işlem bu kapanışa izin vermiyor. Mevcut işlem durumunu kontrol edin.'
    }
    case 'manual_recovery_required': return 'Fiziksel durum belirsiz; insan incelemesi gerekiyor.'
    case 'unavailable': return 'Sunucuya ulaşılamadı. Yeniden deneyin.'
  }
}

export function CaseLifecycleModal({ item, canApproveKaskoException = false, onClose, onUpdated, onUnauthorized, onReload, port }: Props) {
  const commands = useMemo(() => port ?? createHttpCaseLifecycleCommandAdapter(), [port])
  const [isReopen] = useState(() => item.lifecycleStatus === 'closed')
  const kaskoClose = !isReopen && item.type === 'Kasko'
  const [exceptionReason, setExceptionReason] = useState('')
  const [confirmation, setConfirmation] = useState(EMPTY_CONFIRMATION)
  const [reason, setReason] = useState('')
  const [targetStage, setTargetStage] = useState<Exclude<CaseStageCode, 'closed'>>('new_notification')
  const [operation, setOperation] = useState<LifecycleOperationRecord | null>(null)
  const [replacingOperationId, setReplacingOperationId] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [canReload, setCanReload] = useState(false)
  const [canRefreshStatus, setCanRefreshStatus] = useState(false)
  const submitting = useRef(false)
  const mounted = useRef(false)
  const syncedResult = useRef<string | null>(null)
  const polling = useRef(false)
  const pollGeneration = useRef(0)
  const [restoring, setRestoring] = useState(true)
  const stopPolling = useCallback(() => { polling.current = false; pollGeneration.current++ }, [])

  const handleError = (error: unknown, current = operation) => {
    const typed = error instanceof LifecycleCommandError ? error : null
    if (typed?.kind === 'unauthorized') onUnauthorized()
    setCanReload(typed?.kind === 'conflict' && (typed.code === 'version_conflict' || typed.code === 'lifecycle_stale' && current !== null))
    setCanRefreshStatus(typed?.kind === 'unavailable' || typed?.code === 'lifecycle_conflict')
    setMessage(safeError(error, current !== null))
  }

  const reloadLatest = async () => {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    try {
      const latest = await commands.readCase(item.caseId)
      if (!mounted.current) return
      if (latest.caseId !== item.caseId || latest.version === undefined) throw new LifecycleCommandError('unavailable','invalid case response')
      const pending = operation?.canCancel ? await commands.readOperation(item.caseId, operation.id) : null
      if (!mounted.current) return
      onReload(latest)
      if (operation?.linkedFileOperation?.status === 'failed') setReplacingOperationId(operation.id)
      setOperation(pending && !TERMINAL.has(pending.status) ? pending : null)
      if (pending && canTrack(pending)) void poll(pending.id)
      setCanReload(false)
      setCanRefreshStatus(false)
      setConfirmation(EMPTY_CONFIRMATION)
      setMessage(latest.lifecycleStatus === (isReopen ? 'closed' : 'open') ? '' : 'Dosyanın açık/kapalı durumu değişmiş. Bu pencereyi kapatıp dosyanın güncel durumunu kontrol edin.')
    } catch (error) { if (mounted.current) handleError(error) }
    finally { submitting.current = false; if (mounted.current) setBusy(false) }
  }

  const syncResult = async (current: LifecycleOperationRecord, active: () => boolean) => {
    if (syncedResult.current === current.id) return
    const updated = await commands.readCase(item.caseId)
    if (!active()) return
    if (updated.lifecycleStatus !== (isReopen ? 'open' : 'closed')) {
      if (current.status === 'cleanup_pending') throw new LifecycleCommandError('unavailable', 'case result pending')
      setOperation(null)
      onReload(updated)
      return
    }
    syncedResult.current = current.id
    onUpdated(updated)
  }

  const poll = async (operationId: string) => {
    if (polling.current) return
    polling.current = true
    const generation = ++pollGeneration.current
    const active = () => polling.current && pollGeneration.current === generation
    while (active()) {
      await new Promise((resolve) => window.setTimeout(resolve, 1500))
      if (!active()) return
      try {
        const current = await commands.readOperation(item.caseId, operationId)
        if (!active()) return
        setOperation(current)
        if (hasResult(current)) await syncResult(current, active)
        if (!active()) return
        if (!canTrack(current)) {
          polling.current = false
          return
        }
      } catch (error) {
        if (!active()) return
        polling.current = false
        handleError(error, null)
        setCanRefreshStatus(true)
        return
      }
    }
  }

  const submit = async (confirmClose = false, requestException = false) => {
    if (submitting.current || restoring) return
    if (confirmClose && !confirmation.complete) return
    let current = operation
    submitting.current = true
    setBusy(true)
    setMessage('')
    setCanReload(false)
    setCanRefreshStatus(false)
    try {
      if (confirmClose && current?.canCancel && !kaskoClose && current.reason !== PORTAL_CONFIRMATION) {
        await commands.cancel(item.caseId, current)
        if (!mounted.current) return
        current = null
        setOperation(null)
      }
      if (current === null || requestException) {
        if (item.version === undefined) {
          setCanReload(true)
          setMessage('Dosya sürümü bulunamadı. Güncel veriyi yükleyin.')
          return
        }
        if (isReopen && reason.trim().length < 3) return setMessage('Gerekçe en az 3 karakter olmalıdır.')
        const expectedLocationVersion = await commands.readLocationVersion(item.caseId)
        if (!mounted.current) return
        const versions = {
          expectedCaseVersion: item.version, expectedLocationVersion,
          ...(replacingOperationId ? { replaceFailedOperationId: replacingOperationId } : {}),
        }
        current = isReopen
          ? await commands.planReopen(item.caseId, { ...versions, reason: reason.trim(), targetWorkflowStage: targetStage })
          : await commands.planClose(item.caseId, requestException
            ? { ...versions, closeMode: 'with_missing_requirements', reason: exceptionReason.trim(), kaskoExceptionConfirmed: true }
            : kaskoClose
              ? { ...versions, closeMode: 'normal', reason: PORTAL_CONFIRMATION }
              : { ...versions, closeMode: 'with_missing_requirements', reason: PORTAL_CONFIRMATION })
        if (!mounted.current) return
        setOperation(current)
        if (isReopen || kaskoClose) {
          setReplacingOperationId(undefined)
          return
        }
      }
      if (!current.canApprove || current.blockers.length > 0) return
      const queued = await commands.approve(item.caseId, current)
      if (!mounted.current) return
      setReplacingOperationId(undefined)
      setOperation(queued)
      if (canTrack(queued)) void poll(queued.id)
      if (hasResult(queued)) await syncResult(queued, () => mounted.current)
    } catch (error) { if (mounted.current) handleError(error, current) }
    finally { submitting.current = false; if (mounted.current) setBusy(false) }
  }

  const restore = async (latest: LifecycleOperationRecord | null, active: () => boolean) => {
    if (!active()) return
    if (latest === null || latest.operationType !== (isReopen ? 'reopen' : 'close')) {
      setOperation(null)
      return
    }
    setOperation(latest)
    if (isReopen && latest.reason !== null) setReason(latest.reason)
    if (hasResult(latest)) await syncResult(latest, active)
    if (active() && canTrack(latest)) void poll(latest.id)
  }

  const refreshStatus = async () => {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    setMessage('')
    setCanReload(false)
    setCanRefreshStatus(false)
    try {
      if (operation && hasResult(operation)) {
        await syncResult(operation, () => mounted.current)
        if (mounted.current && canTrack(operation)) void poll(operation.id)
      } else {
        const latest = await commands.readLatestOperation(item.caseId)
        await restore(latest, () => mounted.current)
      }
    } catch (error) {
      if (mounted.current) handleError(error)
    } finally { submitting.current = false; if (mounted.current) setBusy(false) }
  }

  useEffect(() => {
    let active = true
    mounted.current = true
    void commands.readLatestOperation(item.caseId).then((latest) => restore(latest, () => active))
      .catch((error: unknown) => { if (active) handleError(error) })
      .finally(() => { if (active) setRestoring(false) })
    return () => { active = false; mounted.current = false; stopPolling() }
    // This subscription belongs to the case, not to each polled operation snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commands, item.caseId, isReopen, stopPolling])

  const completed = operation?.status === 'closed' || operation?.status === 'reopened'
  const recovery = operation?.status === 'manual_recovery_required'
  const confirmClose = !isReopen && (operation === null || operation.status === 'approval_required')
  const showKaskoException = kaskoClose && operation?.status === 'blocked' && canApproveKaskoException
  const canSubmit = !busy && !restoring && !canReload && !canRefreshStatus && item.lifecycleStatus === (isReopen ? 'closed' : 'open')
  return (
      <ModalFrame className={`modal--case-lifecycle${operation === null ? ' modal--case-lifecycle-form' : ''}`} labelledBy="case-lifecycle-title" onClose={() => { stopPolling(); onClose() }} busy={busy}>
        <header className="modal__header">
          <h2 id="case-lifecycle-title">{isReopen ? 'Dosyayı Yeniden Aç' : 'Dosyayı Kapat'}</h2>
          <button className="icon-button" type="button" onClick={() => { stopPolling(); onClose() }} disabled={busy} aria-label="Pencereyi kapat"><X size={18} /></button>
        </header>
        <div className="modal__body case-lifecycle-scroll">
          {(confirmClose || operation?.canApprove) && <p className="form-hint">Taşımayı engelleyen belge uygulaması kaydedilmemiş değişiklikleriyle birlikte kapatılabilir.</p>}
          {confirmClose && <div className="case-lifecycle-form">
            <h3 className="case-closure-question">Dosyayı kapatmak istiyor musunuz?</h3>
            <CaseClosureChecks value={confirmation} onChange={setConfirmation} disabled={busy} />
          </div>}
          {operation === null && isReopen && (
            <div className="case-lifecycle-form">
              <p className="form-hint">Önizlemeyi inceleyip onayladıktan sonra dosya yeniden açılır.</p>
              <label className="form-field"><span>Açılış aşaması</span><select value={targetStage} onChange={(event) => setTargetStage(event.target.value as Exclude<CaseStageCode, 'closed'>)}>
                {CASE_STAGE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select></label>
              <label className="form-field"><span>Gerekçe</span><textarea autoFocus value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} required /></label>
            </div>
          )}
          {operation && (
            <div className="case-lifecycle-preview">
              <div className={`case-form-alert ${completed ? 'case-form-alert--success' : recovery ? 'case-form-alert--error' : ''}`} role="status">
                {completed ? <CheckCircle2 size={17} /> : recovery ? <AlertTriangle size={17} /> : <LoaderCircle className={operation.status === 'queued' || operation.status === 'moving' ? 'spin' : ''} size={17} />}
                <span><strong>{OPERATION_LABELS[operation.status]}</strong>{operation.status === 'cleanup_pending' ? ' · hedef doğrulandı, kaynak temizliği bekliyor' : ''}</span>
              </div>
              {operation.failureReasonCode && <div className="case-form-alert case-form-alert--error" role="alert"><AlertTriangle size={17} /><span>{failureMessage(operation)}</span></div>}
              <details className="operation-details" open={isReopen || recovery || kaskoClose || undefined}>
              <summary>Klasör ve HasarBotu kayıtları</summary>
              <dl className="case-lifecycle-paths">
                <div><dt>Kaynak</dt><dd>{operation.source.storageRootKey} · {operation.source.relativePath}</dd></div>
                <div><dt>Hedef</dt><dd>{operation.destination.storageRootKey} · {operation.destination.relativePath}</dd></div>
                {operation.operationType === 'close' && operation.source.storageRootKey === operation.destination.storageRootKey && operation.source.relativePath === operation.destination.relativePath && <div><dt>Klasör zaten kapalı dosyalar içinde</dt><dd>Onaydan sonra içeriği bulunduğu yerde doğrulanır ve programdaki kapanış tamamlanır.</dd></div>}
                <div><dt>Servis koşulu</dt><dd>{operation.requirementSummary.serviceEligibility?.reason ?? 'Servis atanmamış'}</dd></div>
              </dl>
              {operation.requirementSummary.valueLossSummary?.status === 'present' && (
                <section className="case-lifecycle-value-loss" aria-label="Değer kaybı kapanış özeti">
                  <header>
                    <div><span>Değer Kaybı Kapanış Özeti</span><strong>{STATUS_LABELS[operation.requirementSummary.valueLossSummary.status]}</strong></div>
                  </header>
                  <p>{operation.requirementSummary.valueLossSummary.reason}</p>
                  <dl>
                    <div><dt>Sonuç</dt><dd>{STATUS_LABELS[operation.requirementSummary.valueLossSummary.resultCode ?? ''] ?? 'Belirsiz'}</dd></div>
                    <div><dt>Tutar</dt><dd>{minorCurrency(operation.requirementSummary.valueLossSummary.amountMinor)}</dd></div>
                    <div><dt>Hesap Sürümü</dt><dd>{operation.requirementSummary.valueLossSummary.assessmentVersion === null ? '—' : `v${operation.requirementSummary.valueLossSummary.assessmentVersion}`}</dd></div>
                    <div><dt>Nihai Rapor</dt><dd>{operation.requirementSummary.valueLossSummary.reportId === null ? 'Bulunamadı' : 'Doğrulanmış rapor bağlı'}</dd></div>
                  </dl>
                </section>
              )}
              <div className="case-lifecycle-counts"><span>{operation.requirementSummary.missingCount} eksik</span><span>{operation.requirementSummary.controlRequiredCount} kontrol gerekli</span></div>
              <ul className="case-lifecycle-requirements">
                {operation.requirementSummary.requirements.map((requirement) => <li key={requirement.requirementCode}>
                  <div><strong>{DOCUMENT_LABELS[requirement.canonicalType] ?? requirement.reason}</strong>{DOCUMENT_LABELS[requirement.canonicalType] && <span>{requirement.reason}</span>}</div>
                  <span className={`status-pill lifecycle-requirement--${requirement.status}`}>{STATUS_LABELS[requirement.status]}</span>
                </li>)}
              </ul>
              <details className="operation-details"><summary>Kontrol bilgileri</summary><dl className="case-lifecycle-paths"><div><dt>Kural sürümleri</dt><dd>{operation.requirementSummary.documentRuleVersion} · {operation.requirementSummary.closureRuleVersion}</dd></div><div><dt>Servis kuralı</dt><dd>{operation.requirementSummary.serviceEligibility?.ruleVersion ?? '—'}</dd></div></dl></details>
              {kaskoClose && operation.closeMode === 'with_missing_requirements'
                ? <p className="form-hint">Yönetici istisnası · {operation.reason}</p>
                : operation.warnings.length > 0 && <p className="form-hint">HasarBotu kayıtlarının durumu işlem geçmişinde saklanır.</p>}
              </details>
              {operation.blockers.length > 0 && !confirmClose && <div className="case-form-alert case-form-alert--error" role="alert"><AlertTriangle size={17} /><span>Dosyanın kapanışına ilişkin engel var. Güncel dosya bilgilerini yükleyin.</span></div>}
            </div>
          )}
          {showKaskoException && <label className="form-field"><span>Yönetici istisnası gerekçesi</span><textarea value={exceptionReason} onChange={event => setExceptionReason(event.target.value)} maxLength={500} disabled={busy} /></label>}
          {message && <div className="case-form-alert case-form-alert--error" role="alert"><AlertTriangle size={17} /><span>{message}</span>{canReload && <button className="button button--secondary" type="button" disabled={busy} onClick={() => void reloadLatest()}><RefreshCw size={15} /> Güncel Veriyi Yükle</button>}{canRefreshStatus && <button className="button button--secondary" type="button" disabled={busy} onClick={() => void refreshStatus()}><RefreshCw size={15} /> Durumu yenile</button>}</div>}
        </div>
        <footer className="modal__footer">
          <button className="button button--secondary" type="button" onClick={() => { stopPolling(); onClose() }} disabled={busy}>{operation && (hasResult(operation) || canTrack(operation)) ? 'Pencereyi kapat' : 'Vazgeç'}</button>
          {operation && !canReload && ['stale', 'blocked', 'cancelled', 'failed'].includes(operation.status) && <button className="button button--secondary" type="button" disabled={busy} onClick={() => void reloadLatest()}>Güncel Veriyi Yükle</button>}
          {showKaskoException && <button className="button button--secondary" type="button" disabled={!canSubmit || exceptionReason.trim().length < 3} onClick={() => void submit(false, true)}>İstisnayı önizle</button>}
          {confirmClose
            ? <button className="button button--danger" type="button" onClick={() => void submit(true)} disabled={!canSubmit || !confirmation.complete || (kaskoClose && operation?.closeMode === 'with_missing_requirements' && !canApproveKaskoException)}>{busy ? 'Kapanış başlatılıyor…' : kaskoClose && operation === null ? 'Kapanış önizlemesi oluştur' : 'Evet, dosyayı kapat'}</button>
            : operation === null
            ? <button className="button button--primary" type="button" onClick={() => void submit()} disabled={!canSubmit}>{restoring ? 'İşlem kontrol ediliyor…' : busy ? 'Planlanıyor…' : 'Önizleme Oluştur'}</button>
            : operation.canApprove
              ? <button className="button button--danger" type="button" onClick={() => void submit()} disabled={!canSubmit || operation.blockers.length > 0}>{busy ? 'Kuyruğa alınıyor…' : operation.status === 'failed' ? 'Taşımayı Yeniden Dene' : 'Onayla ve Yeniden Aç'}</button>
              : null}
        </footer>
      </ModalFrame>
  )
}
