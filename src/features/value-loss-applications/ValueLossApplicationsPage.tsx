import { lazy, Suspense, useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { Archive, ArrowLeft, ArrowRight, Calculator as CalculatorIcon, CarFront, ChevronDown, ChevronLeft, ChevronRight, FilePlus2, FileText, Folder, FolderOpen, Search, X } from 'lucide-react'
import { ModalFrame } from '../../components/ModalFrame'
import { ApplicationDocuments, ApplicationPdfPreview, type PdfRevision } from './ApplicationDocuments'
import { documentTypeLabels } from './documentTypeLabels'
import { request, errorText } from './applicationApi'
import '../../styles/office-workspace.css'
import './value-loss-workspace.css'
import {
  valueLossApplicationPageSchema, valueLossApplicationSchema, valueLossApplicationSourcesSchema,
  valueLossArchivePageSchema, valueLossArchiveRootsSchema,
  caseResearchReportResult, type CaseResearchReportResult, type ValueLossApplication, type ValueLossArchivePage,
  valueLossApplicationCasesSchema, valueLossApplicationHistorySchema, valueLossApplicationOutputSchema,
  valueLossArchiveScanSchema,
  valueLossArchiveInspectionResultSchema,
  valueLossApplicationResearchPackageSchema, valueLossApplicationAcceptanceSchema, valueLossApplicationFilingSchema,
  valueLossApplicationWorkspaceSchema,
} from '@hasarbotu/contracts'
import { useSession } from '../../app/sessionContext'
import { canUsePermission } from '../../app/permissions'
import { LoadingState } from '../../components/StateViews'
import { applicationValueLossCalculatorPort } from '../../data/valueLossCalculatorPort'
import { ApplicationFinalAcceptance } from './ApplicationFinalAcceptance'

const Calculator = lazy(() => import('../cases/ValueLossCalculator').then(module => ({ default: module.ApplicationValueLossCalculator })))
const Evidence = lazy(() => import('./ApplicationResearchEvidence').then(module => ({ default: module.ApplicationResearchEvidence })))

const route = '/deger-kaybi'
const statuses: Record<ValueLossApplication['status'], string> = {
  registered: 'Kayıt', review: 'İnceleme', processing: 'İşlem', resolved: 'Sonuçlandı', archived: 'Arşiv',
}
const researchStatuses = { pending: 'Bekliyor', partial: 'Kısmi', complete: 'Tam paket' } as const
const vehicleStatuses = { review: 'İnceleme', 'technical-pilot': 'Teknik pilot', 'operator-confirmed': 'Operatör seçimi' } as const
const eventLabels: Record<string, string> = {
  created: 'Başvuru oluşturuldu', source_linked: 'Kaynak bağlandı', case_linked: 'Ekspertiz dosyası bağlandı',
  calculated: 'Hesap kaydedildi', vehicle_selected: 'Talep aracı seçildi', status_changed: 'Durum güncellendi',
  output_verified: 'Çıktı konumu doğrulandı', package_written: 'Araştırma paketi dosyalandı',
}
const dateFormat = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short' })
type ArchiveEntry = ValueLossArchivePage['entries'][number]
type Selection = { root: string; path: string[]; kind: ArchiveEntry['kind']; modifiedAt?: string; size?: number; confirmed: true }

function ArchiveBrowser({ foldersOnly, onSelect, scanEnabled = false, inspectEnabled = false, initialRoot = '', initialPath = '' }: {
  foldersOnly?: boolean; onSelect?: (selection: Selection) => void; scanEnabled?: boolean; inspectEnabled?: boolean
  initialRoot?: string; initialPath?: string
}) {
  const [roots, setRoots] = useState<ReturnType<typeof valueLossArchiveRootsSchema.parse>['roots']>()
  const [root, setRoot] = useState('')
  const [path, setPath] = useState<string[]>(() => initialPath ? initialPath.split('/') : [])
  const [page, setPage] = useState<ValueLossArchivePage>()
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const [scan, setScan] = useState<ReturnType<typeof valueLossArchiveScanSchema.parse>>()
  const [scanning, setScanning] = useState(false)
  const [inspection, setInspection] = useState<{ name: string; result: ReturnType<typeof valueLossArchiveInspectionResultSchema.parse> }>()
  const [inspecting, setInspecting] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    void request('/archive/roots', valueLossArchiveRootsSchema, abort.signal).then(result => {
      setRoots(result.roots)
      setRoot(result.roots.find(item => item.key === initialRoot)?.key ?? result.roots[0]?.key ?? '')
      if (initialRoot && !result.roots.some(item => item.key === initialRoot)) setPath([])
    }).catch(error => { if (!abort.signal.aborted) setError(errorText(error)) })
    return () => abort.abort()
  }, [initialRoot])
  useEffect(() => {
    if (!root) return
    const abort = new AbortController()
    void request('/archive/browse', valueLossArchivePageSchema, abort.signal, { root, path }).then(setPage)
      .catch(error => { if (!abort.signal.aborted) setError(errorText(error)) })
    return () => abort.abort()
  }, [root, path, version])
  function open(next: string[]) { setPath(next); setPage(undefined); setError(''); setInspection(undefined) }
  function choose(entry: ArchiveEntry) {
    if (!page) return
    onSelect?.({ root, path: [...page.path, entry.name], kind: entry.kind, modifiedAt: entry.modifiedAt,
      ...(entry.size === null ? {} : { size: entry.size }), confirmed: true })
  }
  async function scanRoot() {
    if (scanning) return
    setScanning(true); setError('')
    try { setScan(await request('/archive/scan', valueLossArchiveScanSchema, undefined, { root, path: [] })) }
    catch (error) { setError(errorText(error)) }
    finally { setScanning(false) }
  }
  async function inspect(entry: ArchiveEntry) {
    if (!page || !entry.size) return
    setInspecting(true); setError(''); setInspection(undefined)
    try {
      const result = await request('/archive/inspect', valueLossArchiveInspectionResultSchema, undefined,
        { root, path: [...page.path, entry.name], size: entry.size, modifiedAt: entry.modifiedAt })
      setInspection({ name: entry.name, result })
    } catch (error) { setError(errorText(error)) }
    finally { setInspecting(false) }
  }
  return <section className="vl-archive" aria-label="Arşiv içeriği">
    {error && <p role="alert">{error}</p>}
    {!roots && !error && <LoadingState />}
    {roots?.length === 0 && <p>Erişilebilir arşiv kökü bulunmuyor.</p>}
    {roots && roots.length > 0 && <>
      <div className="vl-archive-bar"><label className="form-field">Arşiv kökü<select value={root} disabled={scanning || inspecting} onChange={event => { setRoot(event.target.value); setScan(undefined); open([]) }}>
        {roots.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
      </select></label>
      <p className="vl-archive-path"><FolderOpen size={16} />{path.length ? path.join(' / ') : 'Kök dizin'}</p>
      {path.length > 0 && <button className="button button--secondary" disabled={inspecting} onClick={() => open(path.slice(0, -1))}>Üst klasör</button>}
      <button className="button button--secondary" onClick={() => { setPage(undefined); setError(''); setVersion(old => old + 1) }}>Yenile</button>
      {scanEnabled && <button className="button button--secondary" aria-disabled={scanning} onClick={() => void scanRoot()}>Tüm kökü önizle</button>}</div>
      {scanning && <LoadingState label="Arşiv listeleniyor" />}
      {scan && <section>
        <h3>Arşivdeki aday gruplar</h3>
        <p>{scan.folders.length} klasör bulundu.</p><details><summary>Teknik ayrıntılar</summary><p>{scan.equalSizeGroups} eşit boyutlu belge grubu</p></details>
        {scan.truncated && <p role="status">Önizleme sınırına ulaşıldı. Kalan klasörleri tek tek açabilirsiniz.</p>}
        <ul>{scan.folders.map(group => <li key={group.path.join('/')}>
          <button className="button button--secondary" disabled={inspecting} onClick={() => open(group.path)}>{group.path.join(' / ') || 'Kök dizin'}</button>
          {' · '}{group.entries.filter(entry => entry.kind === 'document').length} doğrudan belge
        </li>)}</ul>
      </section>}
      {onSelect && page && path.length === 0 && <button className="button button--secondary" onClick={() => onSelect({ root, path: [], kind: 'folder', confirmed: true })}>Kök klasörü seç</button>}
      {!page && !error && <LoadingState />}
      {page && <div className="table-scroll"><table className="case-table">
        <thead><tr><th>Ad</th><th>Tür</th><th>İşlem</th></tr></thead>
        <tbody>{page.entries.filter(entry => !foldersOnly || entry.kind === 'folder' || !onSelect).map(entry => <tr key={entry.name}>
          <td>{entry.kind === 'folder' ? <button className="text-button vl-file-link" disabled={inspecting} onClick={() => open([...page.path, entry.name])}><Folder size={16} />{entry.name}</button>
            : <span className="vl-file-link"><FileText size={16} />{entry.name}</span>}</td><td>{entry.kind === 'folder' ? 'Klasör' : 'Belge · tür doğrulanmadı'}</td>
          <td className="vl-row-actions">{onSelect && (!foldersOnly || entry.kind === 'folder') && <button className="button button--secondary" onClick={() => choose(entry)} aria-label={entry.name + ' seç'}>Seç</button>}
            {inspectEnabled && entry.kind === 'document' && /\.pdf$/iu.test(entry.name) && <button className="button button--secondary"
              disabled={inspecting || !entry.size} onClick={() => void inspect(entry)} aria-label={entry.name + ' tür incelemesi'}>Türü incele</button>}
          </td>
        </tr>)}</tbody>
      </table></div>}
      {page && !page.entries.some(entry => !foldersOnly || !onSelect || entry.kind === 'folder') && <p>Gösterilebilir öğe yok.</p>}
      {page && page.omitted > 0 && <p>{page.omitted} öğe önizleme dışında kaldı.</p>}
      {inspecting && <LoadingState label="PDF yerel olarak inceleniyor" />}
      {inspection && <p role="status">{inspection.name} · {inspection.result.category === 'unknown' ? 'Belge türü belirsiz' :
        'Belge türü adayı: ' + documentTypeLabels[inspection.result.category === 'expert-report-candidate' ? 'expert-report' : inspection.result.category]}
        {inspection.result.source && ' · Sayfa ' + inspection.result.source.page}
        {inspection.result.basis === 'valuation-service-invoice' && ' · Değer kaybı ekspertiz hizmeti faturası'}
        {inspection.result.alternatives && ' · Çelişen belge adayları: ' + inspection.result.alternatives.map(item =>
          documentTypeLabels[item.category === 'expert-report-candidate' ? 'expert-report' : item.category] + ' (s. ' + item.source.page + ')').join(', ')}</p>}
    </>}
  </section>
}

function ApplicationsList({ canWrite }: { canWrite: boolean }) {
  const navigate = useNavigate()
  const [mode, setMode] = useState<'new' | 'folder' | 'browse'>()
  const [selection, setSelection] = useState<Selection>()
  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID())
  const [reference, setReference] = useState('')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('')
  const [offset, setOffset] = useState(0)
  const [reload, setReload] = useState(0)
  const [page, setPage] = useState<ReturnType<typeof valueLossApplicationPageSchema.parse>>()
  const [error, setError] = useState('')
  const [creationError, setCreationError] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    const params = new URLSearchParams({ search: query, offset: String(offset) })
    if (status) params.set('status', status)
    void request('?' + params, valueLossApplicationPageSchema, abort.signal).then(result => { setPage(result); setError('') })
      .catch(error => { if (!abort.signal.aborted) setError(errorText(error)) })
    return () => abort.abort()
  }, [query, offset, status, reload])
  async function create() {
    if (saving || (mode === 'folder' && !selection)) return
    setSaving(true); setCreationError('')
    const folder = mode === 'folder' ? selection : undefined
    try {
      const item = await request('', valueLossApplicationSchema, undefined, {
        requestKey, ...(reference.trim() ? { externalReference: reference.trim() } : {}),
        ...(folder ? { folder: { root: folder.root, path: folder.path, modifiedAt: folder.modifiedAt, confirmed: true } } : {}),
      })
      navigate(route + '/' + item.id)
    } catch (error) { setCreationError(errorText(error)) }
    finally { setSaving(false) }
  }
  function selectMode(next: typeof mode) {
    setMode(next); setSelection(undefined); setReference(''); setCreationError(''); setRequestKey(crypto.randomUUID())
  }
  return <div className="vl-workspace vl-index office-workspace-theme">
    <header className="vl-header">
      <h1>Değer Kaybı Başvuruları</h1>
      <div className="vl-actions">
        <button className="button button--secondary" onClick={() => selectMode('browse')}><Archive size={16} /> Arşivi tara ve önizle</button>
        {canWrite && <button className="button button--secondary" onClick={() => selectMode('folder')}><FolderOpen size={16} /> Mevcut klasörden başvuru</button>}
        {canWrite && <button className="button button--primary" onClick={() => selectMode('new')}><FilePlus2 size={16} /> Yeni başvuru</button>}
      </div>
    </header>
    <section className="vl-index-list" aria-label="Başvuru listesi">
      <form className="vl-toolbar" onSubmit={event => { event.preventDefault(); setPage(undefined); setQuery(search.trim()); setOffset(0); setError(''); setReload(value => value + 1) }}>
        <label className="field field--search vl-search"><Search size={16} aria-hidden="true" /><span className="sr-only">Başvurularda ara</span>
          <input value={search} placeholder="Başvuru referansı veya kimliği" maxLength={160} onChange={event => setSearch(event.target.value)} />
        </label>
        <label className="select-field"><span className="select-field__label">Durum</span>
          <select aria-label="Durum" value={status} onChange={event => { setPage(undefined); setError(''); setStatus(event.target.value); setOffset(0) }}>
            <option value="">Tümü</option>{Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select><ChevronDown size={14} aria-hidden="true" />
        </label>
        <button className="button button--secondary">Ara</button>
        {(query || status) && <button className="text-button" type="button" onClick={() => { setPage(undefined); setSearch(''); setQuery(''); setStatus(''); setOffset(0); setError(''); setReload(value => value + 1) }}>Temizle</button>}
      </form>
      {error && <p className="vl-notice vl-notice--error" role="alert">{error}</p>}
      {!page && !error && <LoadingState label="Başvurular yükleniyor" />}
      {page && (page.items.length > 0 ? <>
        <div className="table-scroll"><table className="case-table vl-table">
          <thead><tr><th>Başvuru</th><th>Durum</th><th>Araştırma</th><th>Talep aracı</th><th>Kayıt tarihi</th><th><span className="sr-only">Aç</span></th></tr></thead>
          <tbody>{page.items.map(item => <tr key={item.id}>
            <td><Link className="vl-file-link" to={route + '/' + item.id}><FileText size={16} />{item.externalReference || 'Referanssız başvuru'}</Link></td>
            <td><span className="vl-status">{statuses[item.status]}</span></td><td>{researchStatuses[item.researchStatus]}</td>
            <td>{vehicleStatuses[item.vehicleStatus]}</td><td>{dateFormat.format(new Date(item.createdAt))}</td>
            <td><Link className="icon-button" aria-label={`${item.externalReference || 'Referanssız başvuru'} detayını aç`} to={route + '/' + item.id}><ArrowRight size={16} /></Link></td>
          </tr>)}</tbody>
        </table></div>
        <footer className="vl-toolbar vl-table-footer">
          <span>{page.items.length === 1 ? `${offset + 1}. başvuru` : `${offset + 1}–${offset + page.items.length}. başvurular`}</span>
          <div className="vl-actions"><button className="icon-button" aria-label="Önceki sayfa" disabled={offset === 0} onClick={() => { setPage(undefined); setOffset(Math.max(0, offset - 25)) }}><ChevronLeft size={17} /></button>
            <button className="icon-button" aria-label="Sonraki sayfa" disabled={page.nextOffset === null} onClick={() => { if (page.nextOffset !== null) { setPage(undefined); setOffset(page.nextOffset) } }}><ChevronRight size={17} /></button></div>
        </footer>
      </> : <div className="vl-empty"><FileText size={25} /><strong>{query || status ? 'Aramanıza uygun başvuru bulunamadı' : 'Henüz başvuru yok'}</strong>
        <p>{offset ? 'Bu sayfada kayıt kalmadı.' : query || status ? 'Aramayı veya durum filtresini değiştirin.' : canWrite ? 'Yeni bir başvuru açabilir veya mevcut arşivden başlayabilirsiniz.' : 'Bu kurum için kayıtlı başvuru bulunmuyor.'}</p>
        {offset > 0 && <button className="button button--secondary" onClick={() => { setPage(undefined); setOffset(Math.max(0, offset - 25)) }}>Önceki sayfa</button>}</div>)}
    </section>
    {mode && <ModalFrame labelledBy="vl-create-title" className={`vl-dialog ${mode === 'new' ? '' : 'vl-dialog--wide'}`} busy={saving} onClose={() => selectMode(undefined)}>
      <header className="modal__header"><h2 id="vl-create-title">{{ new: 'Yeni başvuru', folder: 'Mevcut klasörden başvuru', browse: 'Arşiv önizlemesi' }[mode]}</h2>
        <button className="icon-button" aria-label="Kapat" disabled={saving} onClick={() => selectMode(undefined)}><X size={19} /></button></header>
      <div className="modal__body vl-dialog-body">
        {creationError && <p className="vl-notice vl-notice--error" role="alert">{creationError}</p>}
        {mode !== 'new' && <ArchiveBrowser key={mode} scanEnabled={mode === 'browse'} inspectEnabled={canWrite}
          foldersOnly={mode === 'folder'} onSelect={mode === 'folder' && !saving ? setSelection : undefined} />}
        {mode !== 'browse' && <form id="vl-create-form" onSubmit={event => { event.preventDefault(); void create() }}>
          {mode === 'folder' && <p className="vl-notice">{selection ? 'Seçilen klasör · ' + (selection.path.join(' / ') || 'Kök dizin') : 'Başvuruya bağlamak istediğiniz klasörü seçin.'}</p>}
          <label className="form-field"><span>Dış referans <small className="vl-muted">(isteğe bağlı)</small></span>
            <input maxLength={160} placeholder="Örn. 2026/47" value={reference} disabled={saving} onChange={event => setReference(event.target.value)} />
          </label>
        </form>}
      </div>
      <footer className="modal__footer">
        <button className="button button--secondary" disabled={saving} onClick={() => selectMode(undefined)}>{mode === 'browse' ? 'Kapat' : 'Vazgeç'}</button>
        {mode !== 'browse' && <button className="button button--primary" form="vl-create-form" disabled={saving || (mode === 'folder' && !selection)}>{saving ? 'Oluşturuluyor…' : 'Başvuruyu oluştur'}</button>}
      </footer>
    </ModalFrame>}
  </div>
}

const workflowSteps = [
  { id: 'belgeler', label: 'Belgeler', icon: FileText },
  { id: 'arac', label: 'Talep aracı', icon: CarFront },
  { id: 'arastirma', label: 'Araştırma', icon: Search },
  { id: 'hesap', label: 'Hasar ve hesap', icon: CalculatorIcon },
  { id: 'dosyalama', label: 'Dosyalama', icon: Archive },
] as const
type Step = (typeof workflowSteps)[number]['id']

function ApplicationDetail({ id, canWrite }: { id: string; canWrite: boolean }) {
  const { user } = useSession()
  const [params, setParams] = useSearchParams()
  const step = workflowSteps.find(item => item.id === params.get('bolum'))?.id ?? 'belgeler'
  const [researchArea, setResearchArea] = useState<'tsb' | 'market'>('tsb')
  const [archiveOpen, setArchiveOpen] = useState(false)
  const [preview, setPreview] = useState<{ id: string; name: string; page: number; revision: PdfRevision }>()
  const [sourceRevision, setSourceRevision] = useState(0)
  function openStep(value: Step) {
    setError('')
    setParams({ bolum: value }, { preventScrollReset: true })
  }
  const [item, setItem] = useState<ValueLossApplication>()
  const [sources, setSources] = useState<ReturnType<typeof valueLossApplicationSourcesSchema.parse>['sources']>([])
  const [selection, setSelection] = useState<Selection>()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [reportId, setReportId] = useState('')
  const [report, setReport] = useState<CaseResearchReportResult>()
  const [readingReport, setReadingReport] = useState(false)
  const [resolution, setResolution] = useState({ sourceEntryId: '', sourceKind: 'registration', page: '', engine: '', fuel: '', type: '', reason: '', confirmed: false })
  const [status, setStatus] = useState<ValueLossApplication['status']>('registered')
  const [caseId, setCaseId] = useState('')
  const [cases, setCases] = useState<ReturnType<typeof valueLossApplicationCasesSchema.parse>['cases']>([])
  const [events, setEvents] = useState<ReturnType<typeof valueLossApplicationHistorySchema.parse>['events']>()
  const [output, setOutput] = useState('')
  const [restoredVehicle, setRestoredVehicle] = useState<ReturnType<typeof valueLossApplicationWorkspaceSchema.parse>['vehicle']>(null)
  const [filingPackage, setFilingPackage] = useState<ReturnType<typeof valueLossApplicationResearchPackageSchema.parse>>()
  const [filingError, setFilingError] = useState('')
  const [listingUrl, setListingUrl] = useState('')
  const path = '/' + id
  useEffect(() => {
    const abort = new AbortController()
    void Promise.all([
      request(path, valueLossApplicationSchema, abort.signal),
      request(path + '/sources', valueLossApplicationSourcesSchema, abort.signal),
      request(path + '/case-links', valueLossApplicationCasesSchema, abort.signal),
      request(path + '/workspace', valueLossApplicationWorkspaceSchema, abort.signal),
    ]).then(([item, result, linked, workspace]) => {
      if (abort.signal.aborted) return
      setItem(item); setStatus(item.status); setSources(result.sources); setCases(linked.cases)
      setOutput(workspace.output?.relativePath ?? '')
      if (workspace.vehicle) {
        setReportId(workspace.vehicle.entryId)
        setReport(workspace.vehicle.report)
        setRestoredVehicle(workspace.vehicle)
      }
    })
      .catch(error => { if (!abort.signal.aborted) setError(errorText(error)) })
    return () => abort.abort()
  }, [path])
  useEffect(() => {
    if (step !== 'dosyalama') return
    const abort = new AbortController()
    void request(path + '/research', valueLossApplicationFilingSchema, abort.signal)
      .then(result => { if (!abort.signal.aborted) { setFilingPackage(result.package ?? undefined); setFilingError('') } })
      .catch(error => { if (!abort.signal.aborted) setFilingError(errorText(error)) })
    return () => abort.abort()
  }, [path, step])
  async function link() {
    if (!selection) return
    setSaving(true); setError('')
    try {
      const result = await request(path + '/sources', valueLossApplicationSourcesSchema, undefined, selection)
      setSources(result.sources); setSourceRevision(value => value + 1); setSelection(undefined); setArchiveOpen(false)
    } catch (error) { setError(errorText(error)) }
    finally { setSaving(false) }
  }
  function selectReport(entryId: string) {
    setReportId(entryId); setReport(undefined); setListingUrl('')
    setResolution({ sourceEntryId: '', sourceKind: 'registration', page: '', engine: '', fuel: '', type: '', reason: '', confirmed: false })
  }
  async function readReport(vehicleIndex?: number, confirmResolution = false, entryId = reportId) {
    if (!entryId || readingReport || (vehicleIndex !== undefined && !report)) return
    setReadingReport(true); setError('')
    try {
      const result = await request(path + '/report', caseResearchReportResult, undefined, {
        entryId,
        ...(vehicleIndex !== undefined && report ? { selection: { vehicleIndex, reportSha256: report.sha256, confirmed: true } } : {}),
        ...(confirmResolution ? { resolution: { ...resolution, page: Number(resolution.page) } } : {}),
      })
      setReport(result)
      if (result.target === 'technical_pilot' || result.target === 'operator_confirmed') {
        const vehicleStatus = result.target === 'technical_pilot' ? 'technical-pilot' : 'operator-confirmed'
        setItem(current => current && ({ ...current, vehicleStatus }))
      }
      setListingUrl('')
    } catch (error) { setError(errorText(error)) }
    finally { setReadingReport(false) }
  }
  const reports = sources.filter(source => source.kind === 'document' && /\.pdf$/iu.test(source.path))
  const verifiedIndex = report?.vehicles.findIndex(vehicle => vehicle.selected) ?? -1
  const restoredDamageRecord = restoredVehicle?.entryId === reportId && restoredVehicle.report.sha256 === report?.sha256
    && restoredVehicle.report.vehicles[verifiedIndex]?.selected ? restoredVehicle.damageRecord ?? undefined : undefined
  async function action(job: () => Promise<void>) {
    setSaving(true); setError('')
    try { await job() } catch (error) { setError(errorText(error)) }
    finally { setSaving(false) }
  }
  const linkedFolder = sources.find(source => source.kind === 'folder')
  const outputAllowed = canWrite && canUsePermission(user, 'folders_write', ['admin', 'expert', 'case_manager'])
  const canApprove = outputAllowed && canUsePermission(user, 'documents_write', ['admin', 'expert'])
    && canUsePermission(user, 'analysis_approve', ['admin', 'expert'])
  const ready = Boolean(report && verifiedIndex >= 0 && !report.totalLossPage && !report.accidentDateConflict && (!report.powertrainConflict?.length || report.powertrainResolution))
  const chosenReport = reportId || (reports.length === 1 ? reports[0]?.id ?? '' : '')
  const displayStatuses: Record<Step, string> = {
    belgeler: reports.length ? `${reports.length} PDF` : 'Rapor bekliyor',
    arac: vehicleStatuses[item?.vehicleStatus ?? 'review'],
    arastirma: researchStatuses[item?.researchStatus ?? 'pending'],
    hesap: item?.damageStatus === 'technical-review' ? 'Aidiyet incelendi' : 'Aidiyet bekliyor',
    dosyalama: item?.acceptanceStatus === 'accepted' ? 'Kabul edildi' : item?.researchStatus === 'complete' ? 'Paket dosyalandı' : item?.researchStatus === 'partial' ? 'Kısmi paket' : 'Paket bekliyor',
  }
  return <div className="page office-page office-workspace office-workspace-theme vl-detail">
    <header className="office-workspace-rail">
      <div className="vl-rail-heading">
        <p className="office-workspace-title"><CalculatorIcon size={23} aria-hidden="true" />Değer Kaybı</p>
        <Link className="vl-back" to={route}><ArrowLeft size={16} aria-hidden="true" /> Başvurulara dön</Link>
      </div>
      {item && <>
        <nav className="office-workspace-nav vl-workflow" aria-label="Başvuru iş akışı">
          {workflowSteps.map(({ id: value, label, icon: Icon }) => <button key={value} type="button" aria-current={value === step ? 'step' : undefined}
            onClick={() => openStep(value)}>
            <Icon size={18} aria-hidden="true" /><span><strong>{label}</strong><small>{displayStatuses[value]}</small></span>
          </button>)}
        </nav>
        <label className="office-workspace-select">
          <span className="sr-only">Başvuru adımı</span>
          <select value={step} onChange={event => {
            const next = workflowSteps.find(item => item.id === event.target.value)
            if (next) openStep(next.id)
          }}>
            {workflowSteps.map(({ id: value, label }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </>}
    </header>
    <div className="office-scroll office-workspace-content vl-workspace">
    {error && !archiveOpen && <p className="vl-notice vl-notice--error" role="alert">{error}</p>}
    {!item && !error && <LoadingState label="Başvuru açılıyor" />}
    {item && <>
      <header className="vl-header vl-header--detail">
        <div><h1>{item.externalReference || 'Değer kaybı başvurusu'}</h1>
          <div className="vl-meta"><span className="vl-status">{statuses[item.status]}</span><span>{dateFormat.format(new Date(item.createdAt))}</span>
            {cases.map(link => <Link key={link.id} to={'/dosyalar/' + link.id}>{link.officeNumber}</Link>)}</div>
        </div>
        <details className="vl-management">
          <summary>Başvuru ayarları</summary>
          <div className="vl-management-body">
        {canWrite && <form className="vl-inline-form" onSubmit={event => {
          event.preventDefault()
          void action(async () => setItem(await request(path + '/status', valueLossApplicationSchema, undefined, { previousStatus: item.status, status })))
        }}>
          <label className="form-field">Başvuru durumu<select value={status} onChange={event => setStatus(event.target.value as ValueLossApplication['status'])}>
            {Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <button className="button button--secondary" disabled={saving || item.status === status}>Durumu kaydet</button>
        </form>}
        <h3>Bağlı ekspertiz dosyaları</h3>
        {cases.length > 0 && <ul>{cases.map(link => <li key={link.id}><Link to={'/dosyalar/' + link.id}>{link.officeNumber}</Link></li>)}</ul>}
        {canWrite && canUsePermission(user, 'case_write', ['admin', 'expert', 'case_manager']) && <form className="vl-inline-form" onSubmit={event => {
          event.preventDefault()
          void action(async () => {
            const result = await request(path + '/case-links', valueLossApplicationCasesSchema, undefined, { caseId: caseId.trim() })
            setCases(result.cases); setCaseId('')
          })
        }}>
          <label className="form-field">Ekspertiz dosyasının kimliği<input value={caseId} maxLength={36} onChange={event => setCaseId(event.target.value)} /></label>
          <button className="button button--secondary" disabled={saving || caseId.trim().length !== 36}>Dosyayı ilişkilendir</button>
        </form>}

            <details><summary>Teknik ayrıntılar</summary><p className="vl-wrap">Başvuru kimliği · {id}</p></details>
            <button className="text-button" disabled={saving} onClick={() => void action(async () => {
              setEvents((await request(path + '/history', valueLossApplicationHistorySchema)).events)
            })}>{events ? 'Geçmişi yenile' : 'İşlem geçmişini göster'}</button>
            {events && <ul className="vl-result-list">{events.map(event => <li key={event.id}>{dateFormat.format(new Date(event.occurredAt))} · {eventLabels[event.action.split('.').at(-1) ?? ''] ?? 'Başvuru işlemi'}</li>)}</ul>}
          </div>
        </details>
      </header>
      {step === 'belgeler' && <ApplicationDocuments applicationPath={path} sources={sources} revision={sourceRevision} canWrite={canWrite}
        onAdd={() => { setError(''); setSelection(undefined); setArchiveOpen(true) }}
        onPreview={(source, revision) => setPreview({ id: source.id, name: source.path, page: 1, revision })}
        onReport={entryId => { openStep('arac'); if (entryId !== reportId) { selectReport(entryId); void readReport(undefined, false, entryId) } else if (!report) void readReport(undefined, false, entryId) }}
      />}
      {archiveOpen && <ModalFrame labelledBy="vl-archive-title" className="vl-dialog vl-dialog--wide" busy={saving} onClose={() => setArchiveOpen(false)}>
        <header className="modal__header"><h2 id="vl-archive-title">Arşivden belge ekle</h2><button className="icon-button" aria-label="Kapat" disabled={saving} onClick={() => setArchiveOpen(false)}><X size={19} /></button></header>
        <div className="modal__body vl-dialog-body">
          {error && <p className="vl-notice vl-notice--error" role="alert">{error}</p>}
          <ArchiveBrowser initialRoot={linkedFolder?.root ?? ''} initialPath={linkedFolder?.path ?? ''} onSelect={saving ? undefined : setSelection} inspectEnabled={canWrite} />
        </div>
        <footer className="modal__footer">{selection && <span className="vl-selection">{selection.path.join(' / ') || 'Kök dizin'}</span>}
          <button className="button button--secondary" disabled={saving} onClick={() => setArchiveOpen(false)}>Vazgeç</button>
          <button className="button button--primary" disabled={saving || !selection} onClick={() => void link()}>{saving ? 'Bağlanıyor…' : 'Bu başvuruya bağla'}</button>
        </footer>
      </ModalFrame>}
      {step === 'arac' && <section className="vl-surface vl-content">
        <header className="vl-section-heading"><div><h2>Talep aracı</h2><p>Eksper raporunda değer kaybı talebine konu olan aracı seçin.</p></div></header>
        {!canWrite ? <p className="vl-notice">Araç durumu · {vehicleStatuses[item.vehicleStatus]}</p> : !reports.length
          ? <div className="vl-empty"><FileText size={25} /><strong>Eksper raporu gerekli</strong><button className="button button--secondary" onClick={() => openStep('belgeler')}>Belgelere geç</button></div>
          : <div className="vl-inline-form">
            <label className="form-field">Bağlı eksper raporu<select value={chosenReport} disabled={readingReport} onChange={event => selectReport(event.target.value)}>
              <option value="">PDF seçin</option>{reports.map(source => <option key={source.id} value={source.id}>{source.path}</option>)}</select></label>
            <button className="button button--secondary" disabled={readingReport || !chosenReport} onClick={() => { setReportId(chosenReport); void readReport(undefined, false, chosenReport) }}>Eksper raporunu incele</button>
          </div>}
        {readingReport && <LoadingState label="Eksper raporu inceleniyor" />}
        {report && <>
          {report.vehicles.length === 0 && <p role="status">PDF içinde doğrulanabilir araç bloğu bulunamadı.</p>}
          <ul className="vl-vehicles">{report.vehicles.map((vehicle, index) => <li key={index}>
            <div><strong>{{ insured: 'Sigortalı', victim: 'Mağdur', counterparty: 'Karşı taraf', claimant: 'Raporda tazminat talep edilen araç' }[vehicle.role]}</strong><span>{vehicle.description || 'Araç açıklaması bulunamadı'}</span></div>
            <div className="vl-actions"><button className="text-button" onClick={() => setPreview({ id: reportId, name: reports.find(source => source.id === reportId)?.path ?? 'Eksper raporu', page: vehicle.page, revision: { sha256: report.sha256 } })}>Sayfa {vehicle.page}</button>
              {vehicle.selected ? <span className="vl-status vl-status--success">{report.target === 'technical_pilot' ? 'Teknik pilot seçimi' : 'Operatör seçimi'}</span>
                : <button className="button button--secondary" disabled={readingReport} onClick={() => void readReport(index)}>Talep aracı olarak doğrula</button>}</div>
          </li>)}</ul>
          {report.totalLossPage && <p className="vl-notice">Raporda tam hasar tespit edildi · Sayfa {report.totalLossPage}</p>}
          {!report.accidentDateConflict && <p className="vl-muted">Kaza tarihi · {report.accidentDate?.split('-').reverse().join('.') ?? 'Raporda doğrulanamadı'}</p>}
          {report.pendingRegions > 0 && <p className="vl-notice">Raporda inceleme bekleyen {report.pendingRegions} alan var.</p>}
          {report.accidentDateConflict && <p role="status">Rapordaki kaza tarihleri çelişiyor.</p>}
          {report.powertrainConflict && <ul>{report.powertrainConflict.map((row, index) => <li key={index}>Sayfa {row.page} · {row.text}</li>)}</ul>}
          {report.powertrainResolution && <p role="status">Motor ve yakıt kaynağı doğrulandı · {report.powertrainResolution.engine} · {report.powertrainResolution.fuel}</p>}
          {verifiedIndex >= 0 && Boolean(report.powertrainConflict?.length) && !report.powertrainResolution &&
            <fieldset className="vl-fields" disabled={readingReport}>
              <legend>Motor ve yakıt çelişkisini çöz</legend>
              <label className="form-field">Bağlı doğrulama belgesi<select value={resolution.sourceEntryId}
                onChange={event => setResolution(previous => ({ ...previous, sourceEntryId: event.target.value, confirmed: false }))}>
                <option value="">PDF seçin</option>{reports.filter(source => source.id !== reportId).map(source => <option value={source.id} key={source.id}>{source.path}</option>)}
              </select></label>
              <label className="form-field">Kaynak türü<select value={resolution.sourceKind}
                onChange={event => setResolution(previous => ({ ...previous, sourceKind: event.target.value, confirmed: false }))}>
                <option value="registration">Ruhsat</option><option value="vehicle-record">Doğrulanmış araç kaydı</option>
              </select></label>
              {([['page', 'Kaynak sayfa'], ['engine', 'Motor'], ['fuel', 'Yakıt'], ['type', 'Araç tipi'], ['reason', 'Doğrulama gerekçesi']] as const).map(([key, label]) =>
                <label className="form-field" key={key}>{label}<input value={resolution[key]} maxLength={key === 'reason' ? 500 : 120}
                  onChange={event => setResolution(previous => ({ ...previous, [key]: event.target.value, confirmed: false }))} /></label>)}
              <label><input type="checkbox" checked={resolution.confirmed} onChange={event => setResolution(previous => ({ ...previous, confirmed: event.target.checked }))} />
                {' '}Bu değerleri seçilen kaynak sayfada doğruladım.</label>
              <button className="button button--secondary" disabled={!resolution.confirmed || !resolution.sourceEntryId || !resolution.page
                || !resolution.engine || !resolution.fuel || !resolution.type || resolution.reason.trim().length < 10}
              onClick={() => void readReport(verifiedIndex, true)}>Kaynak doğrulamasını kaydet</button>
            </fieldset>}

          {ready && <div className="vl-actions"><button className="button button--primary" onClick={() => openStep('arastirma')}>Araştırmaya geç <ArrowRight size={16} /></button></div>}
        </>}
      </section>}
      {step === 'arastirma' && <section className="vl-surface vl-content">
        <header className="vl-section-heading"><div><h2>Araştırma ve Otomasyon</h2><p>Güncel ve kaza tarihli kasko değerlerini doğrulayın, üç bağımsız rayiç emsali belirleyin.</p></div></header>
        {ready && <nav className="vl-subnav" aria-label="Araştırma türü">
          <button aria-pressed={researchArea === 'tsb'} onClick={() => setResearchArea('tsb')}>TSB kasko değerleri</button>
          <button aria-pressed={researchArea === 'market'} onClick={() => setResearchArea('market')}>Rayiç emsalleri</button>
        </nav>}
      </section>}
      {step === 'dosyalama' && <section className="vl-surface vl-content">
        <header className="vl-section-heading"><div><h2>Dosyalama</h2><p>Araştırma kaynaklarını başvuru klasörüne kaydedin.</p></div></header>
        <dl className="vl-metrics">
          <div><dt>Araştırma paketi</dt><dd>{researchStatuses[item.researchStatus]}</dd></div>
          <div><dt>Hasar aidiyeti</dt><dd>{item.damageStatus === 'review' ? 'İnceleme bekliyor' : 'Teknik inceleme kaydedildi'}</dd></div>
          <div><dt>Nihai vaka kabulü</dt><dd>{item.acceptanceStatus === 'accepted' ? 'Kabul edildi' : 'Bekliyor'}</dd></div>
        </dl>
        {output && <details><summary>Teknik ayrıntılar</summary><p className="vl-wrap">{output}</p></details>}
        {filingPackage && <details><summary>Dosyalanan paket</summary>
          <p className="vl-wrap">{filingPackage.name}</p><p className="vl-wrap">SHA-256 · {filingPackage.sha256}</p>
        </details>}
        {filingError && <p className="vl-notice vl-notice--error" role="alert">{filingError}</p>}
        <ApplicationFinalAcceptance key={filingPackage?.sha256 ?? id} applicationPath={path} packed={filingPackage} sources={sources}
          canApprove={canApprove} viewerId={user?.id} busy={saving} onSubmit={(packageSha256, damageRecord, decision) => {
            if (!filingPackage?.context || saving) return
            const { binding } = filingPackage.context
            setSaving(true); setFilingError('')
            void request(path + '/research', valueLossApplicationAcceptanceSchema, undefined, {
              binding, operation: { action: 'accept', packageSha256, damageRecord, decision },
            }).then(result => {
              setFilingPackage(current => current?.sha256 === result.packageSha256 ? { ...current, decision: result, acceptance: 'accepted' } : current)
              setItem(current => current && ({ ...current, acceptanceStatus: 'accepted' }))
            }).catch(error => setFilingError(errorText(error))).finally(() => setSaving(false))
          }} />
      </section>}
      {(step === 'arastirma' || step === 'dosyalama' && filingPackage?.acceptance !== 'accepted') && (!ready || !output) && <section className="vl-surface vl-content">
        {!ready ? <div className="vl-empty"><CarFront size={25} /><strong>Talep aracı ve rapor gerekli</strong>
          <p>Devam etmek için eksper raporunu inceleyin ve talep aracını doğrulayın.</p>
          <button className="button button--secondary" onClick={() => openStep('arac')}>Talep aracına geç</button></div>
          : outputAllowed ? <div className="vl-inline-form"><p>Kanıtları saklamak için başvurunun dosyalama konumunu hazırlayın.</p>
            <button className="button button--primary" disabled={saving} onClick={() => void action(async () => {
              const result = await request(path + '/output', valueLossApplicationOutputSchema, undefined, {})
              setOutput(result.relativePath)
            })}>{saving ? 'Hazırlanıyor…' : 'Dosyalama konumunu hazırla'}</button></div>
          : <p className="vl-notice">Bu başvuru için dosyalama konumu kullanılamıyor.</p>}
      </section>}
      {(output || (step === 'arastirma' && researchArea === 'market')) && ready && report && <div hidden={step !== 'arastirma' && step !== 'hesap' && step !== 'dosyalama'}>
        <Suspense fallback={<LoadingState label="Araştırma araçları yükleniyor" />}>
          <Evidence key={reportId + ':' + report.sha256 + ':' + verifiedIndex + ':' + (report.powertrainResolution?.record ?? '')} applicationId={id} entryId={reportId} report={report}
            restoredDamageRecord={restoredDamageRecord}
            listingUrl={listingUrl} onListingUrl={setListingUrl} storageReady={Boolean(output)}
            view={step === 'arastirma' ? researchArea : step === 'hesap' ? 'damage' : 'filing'}
            canApprove={canUsePermission(user, 'analysis_approve', ['admin', 'expert'])}
            onPackage={result => {
              setFilingPackage(result)
              setItem(current => current && ({ ...current, researchStatus: result.researchStatus, acceptanceStatus: result.decision ? 'accepted' : 'pending' }))
            }}
            onDamage={() => setItem(current => current && ({ ...current, damageStatus: 'technical-review' }))} />
        </Suspense>
      </div>}
      {step === 'hesap' && (!ready || !output) && <section className="vl-surface vl-content"><h2>Hasar aidiyeti</h2>
        <p className="vl-notice">Özgün rapor, doğrulanmış talep aracı ve dosyalama konumu hazır olduğunda aidiyet incelemesini kaydedebilirsiniz.</p>
        <button className="button button--secondary" onClick={() => openStep(ready ? 'arastirma' : 'arac')}>{ready ? 'Araştırmaya geç' : 'Talep aracına geç'}</button>
      </section>}
      {step === 'hesap' && <Suspense fallback={<LoadingState label="Hesaplayıcı yükleniyor" />}>
        <Calculator applicationId={id} port={applicationValueLossCalculatorPort} report={report?.target !== 'review' ? report : undefined} />
      </Suspense>}
    </>}
    </div>
    {preview && <ApplicationPdfPreview key={preview.id + ':' + preview.page} applicationPath={path} entryId={preview.id} name={preview.name} initialPage={preview.page} revision={preview.revision} onClose={() => setPreview(undefined)} />}
  </div>
}

export default function ValueLossApplicationsPage() {
  const { applicationId } = useParams()
  const { mode, user } = useSession()
  if (mode !== 'api' || !canUsePermission(user, 'case_read', user?.roles ?? [])) return <p role="alert">Değer kaybı başvurularını görüntüleme yetkiniz bulunmuyor.</p>
  const canWrite = canUsePermission(user, 'analysis_write', ['admin', 'expert', 'case_manager'])
  return applicationId ? <ApplicationDetail key={applicationId} id={applicationId} canWrite={canWrite} /> : <ApplicationsList canWrite={canWrite} />
}
