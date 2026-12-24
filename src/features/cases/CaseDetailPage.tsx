import { canUsePermission } from '../../app/permissions'
import { OpenCaseFolderButton } from '../../components/OpenCaseFolderButton'
import { NoticeSheetButton } from './NoticeSheetButton'
import { ModalFrame } from '../../components/ModalFrame'
import { lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  FileCheck2,
  Files,
  FolderCog,
  History,
  Mail,
  NotebookPen,
  PanelRight,
  RefreshCw,
  Save,
  Scale,
  X,
} from 'lucide-react'
import { Navigate, useLocation, useNavigate, useParams } from 'react-router'
import { formatCurrency } from '../../mocks/cases'
import { useCase } from '../../data/useCase'
import { useCases } from '../../data/useCases'
import { CaseListCacheContext } from '../../data/caseListCache'
import { createHttpCasesAdapter, HttpCasesError } from '../../data/httpAdapter'
import { useActiveCase, NOTE_SAVED_EVENT, QUICK_NOTE_EVENT } from '../../app/activeCase'
import { useSession } from '../../app/sessionContext'
import { LoadingState } from '../../components/StateViews'
import type { CaseRecord } from '../../types/case'
import { CaseEditModal } from './CaseEditModal'
import { CasePlateCorrection } from './CasePlateCorrection'
import { CaseFaultModule } from './CaseFaultModule'
import { WorkspaceProvisioningPanel } from './WorkspaceProvisioningPanel'
import { WorkspaceMonthMovePanel } from './WorkspaceMonthMovePanel'
import { EksistSources } from './EksistSources'
import { CaseLifecycleModal } from './CaseLifecycleModal'
import { CaseClosureChecks } from './CaseClosureChecks'
import { CaseLegacyReferenceFields } from './CaseLegacyReferenceFields'
import { useCaseReferences } from '../../data/useCaseReferences'
import { resolveCaseReferenceNames } from '../../data/caseReferenceNames'
import { CaseTypeAssignment } from './CaseTypeAssignment'
import { TrackingWorkspace } from '../tracking/TrackingWorkspace'
import { CaseDisclosure } from './CaseDisclosure'
import { CaseFileExplorer } from './CaseFileExplorer'
import './case-workspace.css'

const CaseDocumentsModule = lazy(async () => {
  const module = await import('./DocumentPhotoApiModule')
  return { default: module.CaseDocumentsModule }
})
const PolicyPdfTextApiModule = lazy(async () => {
  const module = await import('./PolicyPdfTextApiModule')
  return { default: module.PolicyPdfTextApiModule }
})
const PolicyOcrApiModule = lazy(async () => {
  const module = await import('./PolicyOcrApiModule')
  return { default: module.PolicyOcrApiModule }
})
const PolicyAnalysisWorkspace = lazy(async () => {
  const module = await import('./PolicyAnalysisWorkspace')
  return { default: module.PolicyAnalysisWorkspace }
})
const KascoMandatoryCheckModule = lazy(async () => {
  const module = await import('./KascoMandatoryCheckModule')
  return { default: module.KascoMandatoryCheckModule }
})
const ValueLossCalculator = lazy(async () => {
  const module = await import('./ValueLossCalculator')
  return { default: module.ValueLossCalculator }
})
const CaseOperationsApiModule = lazy(async () => {
  const module = await import('./CaseOperationsApiModule')
  return { default: module.CaseOperationsApiModule }
})
const CaseFeeApiModule = lazy(async () => {
  const module = await import('./CaseFeeApiModule')
  return { default: module.CaseFeeApiModule }
})
const EmailDraftApiModule = lazy(async () => {
  const module = await import('./EmailDraftApiModule')
  return { default: module.EmailDraftApiModule }
})

const CaseVehicleOwnersModule = lazy(async () => {
  const module = await import('./CaseVehicleOwnersModule')
  return { default: module.CaseVehicleOwnersModule }
})
const CaseVehicleProfileModule = lazy(async () => {
  const module = await import('./CaseVehicleProfileModule')
  return { default: module.CaseVehicleProfileModule }
})

const tabs = [
  'Özet',
  'Operasyon',
  'Evrak',
  'Değer Kaybı',
  'E-postalar',
  'Geçmiş',
] as const

type Tab = (typeof tabs)[number] | 'Raporlar ve Ücretler'

const tabIcons = { Özet: Files, Operasyon: ClipboardList, Evrak: FileCheck2, 'Değer Kaybı': Scale, 'E-postalar': Mail, Geçmiş: History }
const formatDay = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeZone: 'UTC' })

function caseDate(value: string | null | undefined) {
  return value ? formatDay.format(new Date(value)) : '—'
}

function CloseCaseModal({ onClose }: { onClose: () => void }) {
  const [confirmation, setConfirmation] = useState({ checked: [] as readonly number[], complete: false })
  return (
    <ModalFrame className="modal--small" labelledBy="close-case-title" onClose={onClose}>
        <header className="modal__header">
          <h2 id="close-case-title">Dosyayı Kapat</h2>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Pencereyi kapat"><X size={18} /></button>
        </header>
        <div className="modal__body">
          <div className="alert-panel alert-panel--warning">
            <AlertTriangle size={18} />
            <div><strong>Demo ortamı</strong><span>Dosya kapatmak için sunucu oturumu gerekir.</span></div>
          </div>
          <h3 className="case-closure-question">Dosyayı kapatmak istiyor musunuz?</h3>
          <CaseClosureChecks value={confirmation} onChange={setConfirmation} />
        </div>
        <footer className="modal__footer">
          <button className="button button--secondary" type="button" onClick={onClose}>Vazgeç</button>
          <button className="button button--danger" type="button" disabled>Evet, dosyayı kapat</button>
        </footer>
    </ModalFrame>
  )
}

function ValueLossModule({ item, onNotice }: { item: CaseRecord; onNotice: (message: string) => void }) {
  const traffic = item.type === 'Trafik'
  return <div className="value-loss-layout"><section className="info-panel"><header><h2>Değer Kaybı Süreci</h2><span className={`status-pill ${traffic ? 'status-pill--late' : 'status-pill--waiting'}`}>{traffic ? 'Zorunlu süreç' : 'İsteğe bağlı'}</span></header>{traffic ? <><p>Trafik dosyasında Değer Kaybı modülü zorunludur. Hesap için hazırlık koşulları tamamlanmalıdır.</p><ul className="readiness-list"><li className="is-ready"><CheckCircle2 size={15} />Araç bilgileri doğrulandı</li><li><CalendarClock size={15} />Parça listesi kesinleşmeyi bekliyor</li><li><CalendarClock size={15} />Onarım / boya işlemleri kesinleşmeyi bekliyor</li></ul></> : <><p>Kasko dosyasında Değer Kaybı zorunlu değildir. Kullanıcı isterse dosya içinde isteğe bağlı modül açabilir.</p><button className="button button--secondary" type="button" onClick={() => onNotice(`${item.plate} için isteğe bağlı Değer Kaybı önizlemesi açıldı.`)}>İsteğe Bağlı Önizleme</button></>}</section><section className="info-panel"><header><h2>Reel Piyasa Analizi</h2><Scale size={16} /></header><dl className="detail-list"><div><dt>Kural Sürümü</dt><dd>RPA 1.0 · 01.07.2026</dd></div><div><dt>Hazırlık</dt><dd>{traffic ? 'Veri Eksik' : 'Başlatılmadı'}</dd></div><div><dt>Emsal Kayıt</dt><dd>0 / 3</dd></div><div><dt>Eksper Onayı</dt><dd>Bekliyor</dd></div></dl><div className="assistant-note"><AlertTriangle size={15} /><span>Sonuç kullanıcı onayı olmadan kesinleştirilemez.</span></div></section></div>
}

function CaseReportsModule({ item, onNotice }: { item: CaseRecord; onNotice: (message: string) => void }) {
  return <div className="module-workspace"><section className="info-panel module-workspace__main"><header><h2>Raporlar</h2><PanelRight size={16} /></header><div className="report-file-list"><button type="button" onClick={() => onNotice('Ön ekspertiz raporu mock önizlemede açıldı.')}><span><strong>Ön Ekspertiz Raporu</strong><small>08.07.2026 · PDF mock</small></span><span className="status-pill status-pill--open">Hazır</span></button><button type="button" onClick={() => onNotice('Nihai rapor henüz hazır değil.')}><span><strong>Nihai Ekspertiz Raporu</strong><small>Kapanışta beklenecek</small></span><span className="status-pill status-pill--waiting">Bekliyor</span></button></div></section><aside className="info-panel"><header><h2>Kapanma Ücreti</h2><span className="status-pill status-pill--review">Kontrol Bekliyor</span></header><dl className="detail-list"><div><dt>Aday Tutar</dt><dd>{formatCurrency(5275)}</dd></div><div><dt>Kaynak</dt><dd>Nihai rapor · sayfa 6</dd></div><div><dt>Dosya</dt><dd>{item.officeNumber}</dd></div></dl><button className="button button--secondary button--block" type="button" onClick={() => onNotice('Kapanma ücreti onay önizlemesi açıldı; kesinleştirme yapılmadı.')}>Onay Önizlemesi</button></aside></div>
}

function EmailsModule({ item, onNotice }: { item: CaseRecord; onNotice: (message: string) => void }) {
  return <div className="email-workspace"><section className="info-panel"><header><h2>E-posta Taslağı</h2><Mail size={16} /></header><div className="email-form"><label><span>Alıcı</span><input value="hasar@ornek-sigorta.test" readOnly /></label><label><span>Konu</span><input value={`${item.officeNumber} · ${item.plate} · Eksik Evrak Talebi`} readOnly /></label><label><span>Mesaj</span><textarea defaultValue={`Merhaba,\n\n${item.officeNumber} numaralı anonim mock dosya için eksik evrakların iletilmesini rica ederiz.\n\nBu metin yalnız UI prototipidir.`} /></label></div></section><aside className="info-panel"><header><h2>Ek Önerileri</h2><FileCheck2 size={16} /></header><ul className="attachment-list"><li>Ön ekspertiz raporu.pdf</li><li>Eksik evrak listesi.pdf</li><li>En fazla 3 hasar fotoğrafı</li></ul><button className="button button--primary button--block" type="button" onClick={() => onNotice('Gmail oluşturma ekranı mock olarak hazırlandı; e-posta gönderilmedi.')}>Gmail Taslağını Aç</button><div className="assistant-note"><AlertTriangle size={15} /><span>Otomatik gönderim yoktur.</span></div></aside></div>
}

function HistoryModule({ item }: { item: CaseRecord }) {
  const events = [
    ['Bugün, 11:45', 'Servis görüşmesi notu eklendi', item.assignee],
    ['Bugün, 10:20', `Dosya aşaması “${item.stage}” olarak kontrol edildi`, 'Sistem'],
    ['Dün, 16:20', 'Eksik evrak kontrolü yenilendi', item.assignee],
    ['08.07.2026', 'Sorumlu ataması yapıldı', 'Ömer Faruk Kaya'],
    ['07.07.2026', 'Dosya mock ihbar akışıyla oluşturuldu', 'Sistem'],
  ]
  return <section className="info-panel history-panel"><header><h2>Dosya Geçmişi</h2><History size={16} /></header><div className="audit-timeline">{events.map(([date, action, actor]) => <article key={`${date}-${action}`}><i /><time>{date}</time><div><strong>{action}</strong><span>{actor}</span></div></article>)}</div></section>
}

export function CaseDetailPage({ legacyTab }: { legacyTab?: 'overview' | 'documents' }) {
  const { caseId } = useParams()
  const location = useLocation()
  const search = new URLSearchParams(location.search)
  const tab = search.get('tab')
  const removedTab = tab !== null && !['overview', 'operations', 'documents', 'fees'].includes(tab)
  if (legacyTab || removedTab) {
    const oldDocumentTabs = ['photos', 'document-photo', 'evrak-fotograf', 'evrak-ve-fotograf', 'evrak ve fotoğraf']
    search.set('tab', legacyTab ?? (oldDocumentTabs.includes(tab?.toLocaleLowerCase('tr-TR') ?? '') ? 'documents' : 'overview'))
    return <Navigate replace to={{ pathname: `/dosyalar/${encodeURIComponent(caseId!)}`, search: `?${search}`, hash: location.hash }} state={location.state} />
  }
  return <CaseDetail key={`${caseId}#${location.search}`} />
}

function CaseSwitcher({ caseId, source }: { caseId: string; source: 'api' | 'mock' }) {
  const navigate = useNavigate()
  const location = useLocation()
  const { user, reportUnauthorized } = useSession()
  const cache = useContext(CaseListCacheContext)
  const prior = source === 'api' && location.state?.fromCaseList ? cache?.read() : null
  const list = prior?.scope === `${source}:${user?.organizationId ?? ''}:${user?.id ?? ''}` ? prior : null
  const { cases } = useCases({ enabled: !list })
  const ids = useMemo(() => list ? [...new Set(list.pages?.flatMap(page => page.items.map(item => item.caseId)))]
    : cases.map(item => item.caseId), [list, cases])
  const index = ids.indexOf(caseId)
  const last = list?.pages?.at(-1)
  const hasMore = Boolean(last && last.page < last.totalPages && list?.query)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  useEffect(() => () => { pending.current = false }, [])

  function open(id: string) {
    navigate(`/dosyalar/${id}`, { state: list ? { fromCaseList: true } : null })
  }
  async function next() {
    if (index < 0 || pending.current) return
    const loaded = ids[index + 1]
    if (loaded) return open(loaded)
    if (!cache || !list?.query || !last || !hasMore) return
    pending.current = true
    setLoading(true)
    setError('')
    try {
      const page = await (list.port ?? createHttpCasesAdapter()).listCasePage({ ...list.query, page: last.page + 1 })
      if (!pending.current || cache.read() !== list) return
      const seen = new Set(ids)
      const following = page.items.find(item => !seen.has(item.caseId))
      if (page.page !== last.page + 1 || !following) {
        setError('Dosya listesi değişti. Listeye dönüp güncel sırayı kontrol edin.')
        return
      }
      cache.write({ ...list, pages: [...(list.pages ?? []), page] })
      open(following.caseId)
    } catch (failure) {
      if (!pending.current) return
      if (failure instanceof HttpCasesError && failure.kind === 'unauthorized') reportUnauthorized()
      else setError('Sonraki dosya yüklenemedi. Yeniden deneyin.')
    } finally {
      if (pending.current) setLoading(false)
      pending.current = false
    }
  }
  return <div className="case-switcher" aria-label="Dosyalar arasında geçiş">
    <button className="icon-button" type="button" disabled={loading || index <= 0} onClick={() => open(ids[index - 1]!)} aria-label="Önceki dosyaya geç"><ChevronLeft size={17} /></button>
    <button className="icon-button" type="button" disabled={loading || index < 0 || (index >= ids.length - 1 && !hasMore)} onClick={() => void next()} aria-label="Sonraki dosyaya geç"><ChevronRight size={17} /></button>
    {error && <span role="alert">{error}</span>}
  </div>
}

function CaseDetail() {
  const { caseId } = useParams()
  const {
    item: baseItem,
    source,
    status: dataStatus,
    reload: reloadCase,
  } = useCase(caseId ?? '')
  const referenceData = useCaseReferences(undefined, { includeUsedInsurers: true }, source === 'api')
  const navigate = useNavigate()
  const location = useLocation()
  const session = useSession()
  const requestedTab = new URLSearchParams(location.search).get('tab')
  const routeTab: Tab | undefined = requestedTab === 'operations' ? 'Operasyon' : requestedTab === 'documents' ? 'Evrak' : requestedTab === 'overview' ? 'Özet' : requestedTab === 'fees' ? 'Raporlar ve Ücretler' : undefined
  const [tabSelection, setTabSelection] = useState<{ key: string;tab: Tab }>(() => {
    let saved: string | null = null
    try { saved = window.sessionStorage.getItem('hasarbotu-active-case-tab') }
    catch { /* A browser storage restriction must not prevent opening a case. */ }
    if (saved === 'Evrak ve Fotoğraf') saved = 'Evrak'
    return { key: location.key,tab: routeTab ?? (tabs.find(tab => tab === saved) ?? 'Özet') }
  })
  const activeTab = tabSelection.key === location.key ? tabSelection.tab : routeTab ?? tabSelection.tab
  const setActiveTab = useCallback((tab: Tab) => setTabSelection({ key: location.key,tab }), [location.key])
  const [closeModalOpen, setCloseModalOpen] = useState(false)
  const [prototypeNotice, setPrototypeNotice] = useState('')
  const [editModalOpen, setEditModalOpen] = useState(false)
  // Yerel override, ait oldugu case ve temel kayit surumuyle birlikte tutulur.
  // Anahtar degisince RENDER sirasinda dusuruluyor; onceden sifirlama efekte
  // baglioldugundan bir frame boyunca eski override gorunebiliyordu.
  const [override, setOverride] = useState<{ key: string; value: CaseRecord | null }>({ key: '', value: null })
  const overrideKey = `${caseId}#${baseItem?.version ?? ''}`
  const caseOverride = override.key === overrideKey ? override.value : null
  const setCaseOverride = useCallback((value: CaseRecord | null) => setOverride({ key: overrideKey, value }), [overrideKey])
  const currentItem = caseOverride?.caseId === caseId ? caseOverride : baseItem
  const item = useMemo(() => currentItem ? resolveCaseReferenceNames(currentItem, referenceData.references) : null, [currentItem, referenceData.references])
  useActiveCase(dataStatus === 'ok' || source === 'mock' ? item : null, source)
  useEffect(() => {
    const showNotes = (event: Event) => {
      if ((event as CustomEvent<{ caseId: string }>).detail?.caseId === caseId) setActiveTab('Operasyon')
    }
    window.addEventListener(NOTE_SAVED_EVENT, showNotes)
    return () => window.removeEventListener(NOTE_SAVED_EVENT, showNotes)
  }, [caseId, setActiveTab])
  const canChangeLifecycle = canUsePermission(session.user,'lifecycle_write',['admin','expert','case_manager'])
  const canEditCase = canUsePermission(session.user, 'case_write', ['admin', 'expert', 'case_manager', 'secretary', 'accounting'])
  const canWriteDocuments = canUsePermission(session.user, 'documents_write', ['admin', 'expert', 'case_manager', 'secretary'])
  const creationResult = (location.state as {
    creationResult?: { caseId: string; officeNumber: string; plate: string }
  } | null)?.creationResult

  useEffect(() => {
    if (activeTab === 'Raporlar ve Ücretler') return
    try { window.sessionStorage.setItem('hasarbotu-active-case-tab', activeTab) }
    catch { /* Tab persistence is optional; the current selection stays in React state. */ }
  }, [activeTab])

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (editModalOpen) setEditModalOpen(false)
      else if (closeModalOpen) setCloseModalOpen(false)
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [closeModalOpen, editModalOpen])

  if (source === 'api' && dataStatus !== 'ok' && dataStatus !== 'not_found') {
    const message = dataStatus === 'loading'
      ? 'Gerçek veriler yükleniyor…'
      : dataStatus === 'unauthorized'
        ? 'Oturum gerekli: gerçek veriye erişmek için API oturumu açın.'
        : 'Servis şu anda kullanılamıyor; bağlantıyı kontrol edin.'
    return (
      <div className="page">
        <h1>Dosya Detayı</h1>
        <p role={dataStatus === 'loading' ? 'status' : 'alert'}>{message}</p>
      </div>
    )
  }

  if (!item) {
    return (
      <main className="not-found">
        <h1>Dosya bulunamadı</h1>
        <p>{source === 'api' ? 'Dosya yok veya organizasyonunuzun erişim alanında değil.' : 'Mock veri içinde bu kimlikle eşleşen dosya yok.'}</p>
        <button className="button button--primary" type="button" onClick={() => navigate('/dosyalar')}>Dosyalara dön</button>
      </main>
    )
  }

  return (
    <main className="page case-detail-page">
      <section className="case-detail-head">
        <button className="icon-button" type="button" onClick={() => navigate('/dosyalar')} aria-label="Dosya listesine dön"><ArrowLeft size={19} /></button>
        <CaseSwitcher caseId={item.caseId} source={source} />
        <div className="case-detail-head__identity">
          <span className="plate plate--large">{item.plate}</span>
          <div><strong>{item.officeNumber}</strong><span>{item.company !== '—' && `${item.company} · `}{item.type}</span></div>
        </div>
        <div className="case-detail-head__stage"><span>{item.stage}</span><strong className={`status-pill status-pill--${item.status === 'Açık' ? 'open' : item.status === 'Gecikmiş' ? 'late' : item.status === 'Kontrol Bekliyor' ? 'review' : 'waiting'}`}>{item.status}</strong></div>
        <div className="case-detail-head__actions">
          <NoticeSheetButton caseId={item.caseId} plate={item.plate} source={source} />
          {source === 'api' && canEditCase && <CasePlateCorrection key={item.caseId} caseId={item.caseId} plate={item.plate} onUpdated={reloadCase} />}
          {activeTab !== 'Evrak' && <OpenCaseFolderButton caseId={item.caseId} />}
          <button className="button button--secondary" type="button" onClick={() => {
            if (source === 'api') {
              reloadCase()
              setPrototypeNotice('Güncel dosya verisi sunucudan yükleniyor.')
            } else setPrototypeNotice(`${item.plate} mock verisi yenilendi.`)
          }} aria-label="Tek Dosyayı Yenile" title="Tek Dosyayı Yenile"><RefreshCw size={15} /></button>
          {source === 'api' && item.lifecycleStatus !== 'closed' ? (
            <button className="button button--primary" type="button" disabled={!canEditCase} aria-label="Temel Bilgileri Düzenle" title={canEditCase ? undefined : 'Dosya düzenleme yetkiniz yok.'} onClick={() => setEditModalOpen(true)}><Save size={15} /> Düzenle</button>
          ) : source === 'mock' ? (
            <>
              <button className="button button--secondary" type="button" onClick={() => setPrototypeNotice('Mock not düzenleyicisi hazırlandı.')}><NotebookPen size={15} /> Not Ekle</button>
              <button className="button button--secondary" type="button" onClick={() => setPrototypeNotice('UI taslağı yerel mock durumda saklandı.')}><Save size={15} /> Taslağı Kaydet</button>
            </>
          ) : null}
          {source === 'api' && <button className="button button--secondary" type="button" onClick={() => window.dispatchEvent(new Event(QUICK_NOTE_EVENT))}><NotebookPen size={15} /> Hızlı Not</button>}
          {(source === 'mock' || canChangeLifecycle) && <button className="button button--danger-ghost" type="button" disabled={item.type === 'Seçiniz'} title={item.type === 'Seçiniz' ? 'Önce dosya türünü seçin.' : undefined} onClick={() => setCloseModalOpen(true)}>{source === 'api' && item.lifecycleStatus === 'closed' ? 'Dosyayı Yeniden Aç' : 'Dosyayı Kapat'}</button>}
        </div>
      </section>

      {source === 'api' && (item.type === 'Seçiniz' || item.lifecycleStatus === 'closed') && <CaseTypeAssignment key={`${item.caseId}:${item.version}`} item={item}
        canEdit={canUsePermission(session.user, 'case_write', ['admin', 'expert', 'case_manager'])}
        onUpdated={() => reloadCase()} onUnauthorized={session.reportUnauthorized} />}

      {creationResult?.caseId === item.caseId && (
        <div className="case-created-banner" role="status">
          <CheckCircle2 size={17} />
          <span><strong>Dosya oluşturuldu.</strong> {item.officeNumber}</span>
        </div>
      )}

      <nav className="case-tabs" aria-label="Dosya modülleri">
        {tabs.map((tab) => {
          const Icon = tabIcons[tab]
          return <button className={activeTab === tab ? 'is-active' : ''} aria-current={activeTab === tab ? 'page' : undefined} type="button" key={tab} onClick={() => setActiveTab(tab)}><Icon size={15} aria-hidden="true" />{tab}</button>
        })}
      </nav>

      <div className="case-detail-content case-detail-content--assistant-closed">
        <section className={`case-module${activeTab === 'Özet' || activeTab === 'Operasyon' || activeTab === 'Evrak' ? ' case-module--workspace' : ''}`}>
          <header className="module-heading">
            <h1>{activeTab}</h1>
            {source === 'mock' && <span className="mock-label">Mock prototip</span>}
          </header>

          <Suspense fallback={<LoadingState label={`${activeTab} modülü hazırlanıyor`} />}>
            {source === 'api' && item.type === 'Seçiniz' && ['Değer Kaybı', 'Raporlar ve Ücretler', 'E-postalar'].includes(activeTab)
              ? <p role="status">Bu modülü kullanmak için dosya türünü Trafik veya Kasko olarak seçin.</p>
              : activeTab === 'Özet' ? (
            <div className="case-overview">
              <section className="info-panel case-overview__facts">
                <header><h2>Dosya bilgileri</h2></header>
                <dl className="overview-fields">
                  <div className="case-overview__priority"><dt>Hasar Dosya No</dt><dd>{item.claimNumber}</dd></div>
                  <div className="case-overview__priority"><dt>İhbar Föyü No</dt><dd>{item.noticeNumber}</dd></div>
                  {item.insured !== '—' && <div className="case-overview__priority"><dt>Sigortalı</dt><dd>{item.insured}</dd></div>}
                  <div className="case-overview__priority"><dt>Takip tarihi</dt><dd><button type="button" className="text-button" onClick={() => setActiveTab('Operasyon')}>{item.followUp}<ChevronRight size={13} /></button></dd></div>
                  {source === 'mock' && <div><dt>Araç</dt><dd>{item.vehicle}</dd></div>}
                  {source === 'api' && <><div><dt>Hasar tarihi</dt><dd>{caseDate(item.lossDate)}</dd></div><div><dt>İhbar tarihi</dt><dd>{caseDate(item.notificationDate)}</dd></div></>}
                  {source === 'mock' && <div><dt>Tahmini Hasar</dt><dd>{formatCurrency(item.estimatedDamage)}</dd></div>}
                  {source === 'api'
                    ? <CaseLegacyReferenceFields item={item} references={referenceData.references} />
                    : <><div><dt>Servis</dt><dd>{item.service}</dd></div><div><dt>Sorumlu</dt><dd>{item.assignee}</dd></div><div><dt>Eksper</dt><dd>{item.expert}</dd></div></>}
                </dl>
              </section>
              {source === 'api' && <>
                <div className="case-overview__vehicle">
                  <CaseVehicleProfileModule caseId={item.caseId} onSaved={reloadCase} summaryVehicle={item.vehicle} />
                  <CaseVehicleOwnersModule caseId={item.caseId} compact />
                  <CaseFaultModule caseId={item.caseId} />
                </div>
                <WorkspaceMonthMovePanel key={item.caseId} caseId={item.caseId}
                  canWrite={canChangeLifecycle && item.lifecycleStatus !== 'closed'}
                  onUnauthorized={session.reportUnauthorized} onMoved={reloadCase} compact />
                <CaseDisclosure label="Klasör oluşturma ve kaynaklar" icon={<FolderCog size={15} />}>
                  <WorkspaceProvisioningPanel
                  caseId={item.caseId}
                  notificationDate={item.notificationDate ?? null}
                  onUnauthorized={session.reportUnauthorized}
                  />
                  <EksistSources caseId={item.caseId} />
                </CaseDisclosure>
              </>}
            </div>
          ) : activeTab === 'Operasyon' && source === 'api' ? (
            <div className="case-operations-workspace"><CaseOperationsApiModule
              item={item}
              currentUserId={session.user?.id}
              source={source}
              onUnauthorized={session.reportUnauthorized}
              onReloadCase={reloadCase}
            /><TrackingWorkspace key={item.caseId} caseId={item.caseId} view="operations" /></div>
          ) : activeTab === 'Operasyon' ? (
            <div className="module-workspace">
              <section className="info-panel module-workspace__main">
                <header><h2>Notlar ve Görüşmeler</h2><NotebookPen size={16} /></header>
                <article className="long-note">
                  <div><strong>Servis Görüşmesi</strong><span>Bugün, 11:45 · Ahmet Yılmaz</span></div>
                  <p>Servis yetkilisiyle yapılan görüşmede aracın söküm işleminin tamamlandığı, ön panel ve sol şasi ucunda ölçüm gerektiği bildirildi. ölçüm sonuçlarının fotoğraf ve servis formuyla birlikte dosyaya eklenmesi istendi. Mağdura gün içinde bilgi verilecek; sigorta şirketi onarım onayı için güncel tahmini hasar tutarı ve gerekçeli servis notu bekliyor.</p>
                </article>
                <article className="long-note">
                  <div><strong>İç Not</strong><span>Dün, 16:20 · Sistem</span></div>
                  <p>Eksik evrak kontrolü yenilendi. İmzalı KTT ve ruhsat görüntüsü talep edildi; görev sonucu notu girilmeden takip tamamlanmış sayılmayacak.</p>
                </article>
              </section>
              <aside className="info-panel">
                <header><h2>Açık Görevler</h2><ClipboardList size={16} /></header>
                <ul className="task-list">
                  <li><span>Servis ölçüm formunu al</span><strong>Bugün</strong></li>
                  <li><span>Eksik evrak dönüşünü kontrol et</span><strong>14:30</strong></li>
                  <li><span>Mağdura bilgi ver</span><strong>16:00</strong></li>
                </ul>
              </aside>
            </div>
          ) : activeTab === 'Evrak' ? source === 'api' ? (
            <div className="case-document-stack">
              <CaseFileExplorer key={item.caseId} caseId={item.caseId} plate={item.plate} canWrite={canWriteDocuments && item.lifecycleStatus !== 'closed'} />
              {item.type !== 'Seçiniz' && <CaseDisclosure label="Evrak kontrolü" icon={<FileCheck2 size={15} />}>
                <CaseDocumentsModule caseId={item.caseId} source={source} />
              </CaseDisclosure>}
              {item.type === 'Kasko' && <CaseDisclosure label="Poliçe ve kasko kontrolleri" icon={<Scale size={15} />}>
                <PolicyPdfTextApiModule caseId={item.caseId} source={source} />
                <PolicyOcrApiModule caseId={item.caseId} source={source} />
                <PolicyAnalysisWorkspace caseId={item.caseId} source={source} />
                <KascoMandatoryCheckModule caseId={item.caseId} source={source} />
              </CaseDisclosure>}
            </div>
          ) : (
            <section className="document-checklist">
              <header><h2>Genel Evrak</h2><span className="status-pill status-pill--review">{item.missingDocuments} eksik</span></header>
              <ul>
                <li className="is-complete"><CheckCircle2 size={15} /><span>Poliçe</span><strong>Mevcut</strong></li>
                <li className="is-complete"><CheckCircle2 size={15} /><span>SBM Ağır Hasar</span><strong>Mevcut</strong></li>
                <li className="is-missing"><AlertTriangle size={15} /><span>İmzalı KTT</span><strong>Eksik</strong></li>
                <li className="is-missing"><AlertTriangle size={15} /><span>Ruhsat görüntüsü</span><strong>Eksik</strong></li>
              </ul>
            </section>
          ) : activeTab === 'Değer Kaybı' ? source === 'api'
                ? <ValueLossCalculator item={item} source={source} />
                : <ValueLossModule item={item} onNotice={setPrototypeNotice} />
                : activeTab === 'Raporlar ve Ücretler' ? source === 'api'
                  ? <CaseFeeApiModule item={item} source={source} />
                  : <CaseReportsModule item={item} onNotice={setPrototypeNotice} />
                  : activeTab === 'E-postalar' ? source === 'api'
                    ? <EmailDraftApiModule item={item} source={source} onUnauthorized={session.reportUnauthorized} />
                    : <EmailsModule item={item} onNotice={setPrototypeNotice} />
                    : source === 'api'
                      ? <CaseOperationsApiModule key={item.caseId} item={item} source={source} onReloadCase={reloadCase} onUnauthorized={session.reportUnauthorized} historyOnly />
                      : <HistoryModule item={item} />}
          </Suspense>
        </section>


      </div>

      {closeModalOpen && (source === 'mock'
        ? <CloseCaseModal onClose={() => setCloseModalOpen(false)} />
        : session.user !== null && <CaseLifecycleModal
            item={item}
            canApproveKaskoException={session.user.roles.includes('admin')}
            onClose={() => setCloseModalOpen(false)}
            onUnauthorized={session.reportUnauthorized}
            onReload={(updated) => {
              setCaseOverride(updated)
              setPrototypeNotice('Güncel dosya bilgileri yüklendi.')
            }}
            onUpdated={(updated) => {
              setCaseOverride(updated)
              setPrototypeNotice(updated.lifecycleStatus === 'closed' ? 'Dosya güvenle kapatıldı.' : 'Dosya aynı kimlik ve ofis numarasıyla yeniden açıldı.')
            }}
          />)}
      {editModalOpen && source === 'api' && canEditCase && session.user !== null && (
        <CaseEditModal
          item={item}
          currentUser={session.user}
          onClose={() => setEditModalOpen(false)}
          onUnauthorized={session.reportUnauthorized}
          onReload={() => {
            setEditModalOpen(false)
            reloadCase()
            setPrototypeNotice('Çakışma sonrası güncel veri sunucudan yükleniyor.')
          }}
          onUpdated={(updated) => {
            setEditModalOpen(false)
            if (updated.insurerId !== item.insurerId) {
              reloadCase()
              setPrototypeNotice(`Şirket güncellendi · Ofis dosya numarası ${updated.officeNumber}`)
            } else {
              setCaseOverride({ ...updated, numberHistory: item.numberHistory })
              setPrototypeNotice(`Değişiklik kaydedildi · yeni sürüm ${updated.version ?? '—'}`)
            }
          }}
        />
      )}
      {prototypeNotice && <button className="prototype-toast" type="button" onClick={() => setPrototypeNotice('')} aria-live="polite"><CheckCircle2 size={15} />{prototypeNotice}<X size={14} /></button>}
    </main>
  )
}
