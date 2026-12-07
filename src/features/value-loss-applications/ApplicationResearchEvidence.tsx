import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import {
  caseResearchEvidenceInput, valueLossApplicationEvidenceSummarySchema, caseResearchTsbQuery, parseManualListingUrl, valueLossApplicationsRoute,
  valueLossApplicationResearchPackageSchema, type CaseResearchReportResult, type CaseResearchTsbCapture, type CaseResearchTsbQuery,
  valueLossApplicationDamageRecordSchema, peugeot208ActiveEtg5Profile, type valueLossApplicationResearchSchema,
  valueLossApplicationMarketResponseSchema, valueLossMarketCandidatesSchema, type ValueLossMarketCandidate, type CaseResearchMarketApproval,
} from '@hasarbotu/contracts'
import { MarketCaptureForm } from '../cases/MarketCaptureForm'
import { TsbBrowserCapture } from '../cases/TsbBrowserCapture'
import { recommendMarket } from './marketRecommendation'

type Operation = z.infer<typeof valueLossApplicationResearchSchema>['operation']
type TsbCaptureResult = { status: 'captured'; capture: CaseResearchTsbCapture }
  | { status: 'candidates'; candidates: { id: string; label: string }[] }
  | { status: 'restricted' | 'unavailable' | 'cancelled' | 'timeout' }
type DesktopCapture = { capture(id: string, query: CaseResearchTsbQuery): Promise<TsbCaptureResult>; cancel(id: string): Promise<void> }
const desktopCapture = () => (window as Window & { hasarbotuTsbResearch?: DesktopCapture }).hasarbotuTsbResearch
const savedTsbSchema = z.object({ status: z.literal('verified'), amountKurus: z.number() })
const savedListingSchema = z.object({ sha256: z.hash('sha256') })
const money = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' })
const percent = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1, style: 'percent' })
const price = (kurus: number) => money.format(kurus / 100)
const labels = { trim: 'Donanım', engine: 'Motor', fuel: 'Yakıt', transmission: 'Şanzıman', body: 'Kasa', damageHistory: 'Hasar geçmişi' } as const

export function ApplicationResearchEvidence({ applicationId, report, entryId, canApprove, storageReady = true, view, listingUrl, listingCandidate, restoredDamageRecord, onListingUrl, onPackage, onDamage }: {
  applicationId: string; entryId: string; report: CaseResearchReportResult; canApprove: boolean
  storageReady?: boolean
  view: 'tsb' | 'market' | 'damage' | 'filing'
  listingUrl: string
  listingCandidate?: Omit<ValueLossMarketCandidate, 'url'>
  restoredDamageRecord?: string
  onListingUrl(url: string): void
  onPackage(result: z.infer<typeof valueLossApplicationResearchPackageSchema>): void
  onDamage(): void
}) {
  const fields = new Map(report.fields.map(field => [field.key, field.value]))
  const [profile, setProfile] = useState(() => ({
    brand: fields.get('brand') ?? '', model: fields.get('model') ?? '', modelYear: Number(fields.get('modelYear')),
    trim: fields.get('trim') ?? '', engine: report.powertrainResolution?.engine ?? fields.get('engine') ?? '',
    fuel: report.powertrainResolution?.fuel ?? fields.get('fuel') ?? '',
    transmission: fields.get('transmission') ?? '', body: fields.get('body') ?? '',
    mileageKm: fields.has('mileage') ? Number(fields.get('mileage')) : null, damageHistory: '',
  }))
  const [profileExpanded, setProfileExpanded] = useState(() => !caseResearchEvidenceInput.shape.vehicle.safeParse(profile).success)
  const [code, setCode] = useState('')
  const [mode, setMode] = useState<'current' | 'historical'>('current')
  const [browser, setBrowser] = useState(false)
  const [candidates, setCandidates] = useState<{ id: string; label: string }[]>([])
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [tsbSaved, setTsbSaved] = useState<Partial<Record<'current' | 'historical', number>>>({})
  const [sending, setSending] = useState(false)
  const [loadingMarket, setLoadingMarket] = useState(false)
  const busy = sending || loadingMarket
  const [summary, setSummary] = useState<z.infer<typeof valueLossApplicationEvidenceSummarySchema>>()
  const [marketItems, setMarketItems] = useState<z.infer<typeof valueLossMarketCandidatesSchema>['items']>()
  const [manualMarketIds, setManualMarketIds] = useState<string[]>()
  const pendingDiscovery = useRef<ValueLossMarketCandidate[]>([])
  const [marketMessage, setMarketMessage] = useState('')
  const [savedEvidence, setSavedEvidence] = useState<string[]>([])
  const [filedSources, setFiledSources] = useState<string[]>([])
  const [damageRecord, setDamageRecord] = useState(restoredDamageRecord ?? '')
  const [damageReview, setDamageReview] = useState({ page: '', firstTablePage: '', lastTablePage: '', excerpt: '', confirmed: false })
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const vehicleIndex = report.vehicles.findIndex(vehicle => vehicle.selected)
  const listing = parseManualListingUrl(listingUrl)
  const type = report.powertrainResolution?.type ?? fields.get('type')
  const tsb = caseResearchTsbQuery.safeParse({
    vehicle: { brand: profile.brand, type, modelYear: profile.modelYear, ...(code.trim() ? { code: code.trim() } : {}) },
    period: mode === 'current' ? { kind: 'current' } : { kind: 'historical', day: report.accidentDate },
  })
  const vehicle = caseResearchEvidenceInput.shape.vehicle.safeParse(profile)
  const savedCandidate = listing && marketItems?.find(item => {
    const source = parseManualListingUrl(item.url)
    return source?.provider === listing.provider && source.id === listing.id
  })
  const send = useCallback(async <T,>(operation: Operation, schema: { parse(value: unknown): T }, signal: AbortSignal): Promise<T> => {
    const response = await fetch(valueLossApplicationsRoute + '/' + encodeURIComponent(applicationId) + '/research', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal, headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ binding: { entryId, reportSha256: report.sha256, vehicleIndex }, operation }),
    })
    if (!response.ok) {
      const error = await response.json().catch(() => null)
      if (error?.code === 'case_not_fresh') throw new Error('Kaynak veya çıktı klasörü için pCloud tazeliği doğrulanamadı.')
      if (error?.code === 'research_source_restricted') throw new Error('TSB Excel erişimi kısıtladı.')
      if (error?.code === 'research_busy') throw new Error('Önceki araştırma işlemi sürüyor. Kısa bir süre sonra yeniden deneyin.')
      if (error?.code === 'research_evidence_incomplete') throw new Error('Seçilen paket için doğrulanmış kaynaklar yetersiz.')
      if (error?.code === 'research_binding_required') throw new Error('Nihai kabul için gerçek başvuruya ait doğrulanmış hasar aidiyeti gerekiyor.')
      if (error?.code === 'research_binding_source_unverified') throw new Error('Seçili araca ait başlık, plaka veya şasi ifadesini ve fiziksel sayfa aralığını rapordan doğrulayın.')
      if (response.status === 409) throw new Error('Araştırma kaynağı veya çıktı kimliği doğrulanamadı.')
      if (response.status === 404) throw new Error('Önce pilot çıktı klasörünü ve talep aracını doğrulayın.')
      throw new Error('Araştırma işlemi tamamlanamadı.')
    }
    return schema.parse(await response.json())
  }, [applicationId, entryId, report.sha256, vehicleIndex])

  useEffect(() => {
    if (view !== 'market' || !storageReady || sending || (marketItems && !pendingDiscovery.current.length)) return
    const controller = new AbortController()
    const pending = pendingDiscovery.current
    setLoadingMarket(true)
    void send({ action: 'market-candidates', ...(pending.length ? { items: pending } : {}) }, valueLossMarketCandidatesSchema, controller.signal)
      .then(result => {
        pendingDiscovery.current = []
        setMarketItems(result.items)
        if (pending.length) setMarketMessage('KimBulur adayları kaydedildi.')
      })
      .catch(() => { if (!controller.signal.aborted) setMarketMessage('Kayıtlı emsal adayları yüklenemedi.') })
      .finally(() => { if (!controller.signal.aborted) setLoadingMarket(false) })
    return () => { controller.abort(); setLoadingMarket(false) }
  }, [view, storageReady, send, sending, marketItems])

  async function run(job: (signal: AbortSignal) => Promise<void>) {
    if (busy || active.current) return
    const controller = new AbortController()
    active.current = controller
    setSending(true); setMessage(''); setError('')
    try { await job(controller.signal) } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error && error.name === 'Error' ? error.message : 'Araştırma tamamlanamadı.') }
    finally { active.current = null; if (!controller.signal.aborted) setSending(false) }
  }
  function discover() {
    void run(async signal => {
      const response = await fetch(valueLossApplicationsRoute + '/' + encodeURIComponent(applicationId) + '/market-discovery', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ entryId, reportSha256: report.sha256, vehicleIndex }),
      })
      if (!response.ok) throw new Error('İzinli ilan keşfi tamamlanamadı.')
      const result = valueLossApplicationMarketResponseSchema.parse(await response.json())
      if (!result.items.length) {
        setMarketMessage(result.blocked || result.unavailable ? 'KimBulur şu anda kullanılamıyor.' : 'KimBulur yeni aday bulamadı.')
        return
      }
      const items = result.items.map(item => ({ ...item, channel: 'provider' as const }))
      if (storageReady) setMarketItems((await send({ action: 'market-candidates', items }, valueLossMarketCandidatesSchema, signal)).items)
      else { pendingDiscovery.current = items; setMarketItems(items) }
      setMarketMessage(storageReady ? 'KimBulur adayları kaydedildi.' : 'KimBulur adayları bulundu. Kayıt için dosyalama konumunu hazırlayın.')
    })
  }
  async function saveTsb(capture: CaseResearchTsbCapture, signal: AbortSignal) {
    const result = await send({ action: 'tsb', capture }, savedTsbSchema, signal)
    setCode(capture.vehicle.code)
    setTsbSaved(previous => ({ ...previous, [capture.period.kind]: result.amountKurus }))
    setSummary(undefined)
    setMessage('TSB kanıtı kaydedildi · ' + money.format(result.amountKurus / 100))
  }
  function liveTsb(optionId?: string) {
    const bridge = desktopCapture()
    if (!tsb.success || !bridge) return
    void run(async signal => {
      const id = crypto.randomUUID()
      const cancel = () => { void bridge.cancel(id).catch(() => undefined) }
      signal.addEventListener('abort', cancel, { once: true })
      try {
        const result = await bridge.capture(id, { ...tsb.data, ...(optionId ? { optionId } : {}) })
        if (signal.aborted) return
        if (result.status === 'captured') { setCandidates([]); await saveTsb(result.capture, signal) }
        else if (result.status === 'candidates') setCandidates(result.candidates)
        else { setBrowser(true); setMessage('Canlı TSB sorgusu tamamlanamadı. Tarayıcı kanıtı ekleyebilirsiniz.') }
      } finally { signal.removeEventListener('abort', cancel) }
    })
  }
  const verify = (partial?: boolean) => {
    if (!vehicle.success) return
    const data = { vehicle: vehicle.data, ...(code.trim() ? { code: code.trim() } : {}), ...(type ? { type } : {}) }
    void run(async signal => {
      if (partial === undefined) { setSummary(await send({ ...data, action: 'verify', includeComparables: true }, valueLossApplicationEvidenceSummarySchema, signal)); return }
      const result = await send({ ...data, action: 'package', ...(partial ? { partial: true } : {}), ...(damageRecord ? { damageRecord } : {}) }, valueLossApplicationResearchPackageSchema, signal)
      setFiledSources(result.summary.market.sources ?? [])
      setSummary(previous => ({
        ...result.summary,
        ...(previous?.comparables && previous.market.sources?.join('\n') === result.summary.market.sources?.join('\n')
          && previous.market.amountKurus === result.summary.market.amountKurus ? { comparables: previous.comparables } : {}),
      }))
      onPackage(result)
      setMessage(result.researchStatus === 'complete' ? 'Tam paket dosyalandı.' : 'Kısmi paket dosyalandı.')
    })
  }
  const norm = (value: string) => value.toLocaleLowerCase('tr-TR').normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ı', 'i').trim().replace(/\s+/gu, '-')
  const slug = [profile.brand, profile.model].map(norm).join('-')
  const peugeot = slug === 'peugeot-208' && peugeot208ActiveEtg5Profile(report.powertrainResolution?.type ?? fields.get('type'))
  const recommendation = useMemo(() => {
    if (view !== 'market' || !marketItems?.length) return
    const resolved = slug === 'peugeot-208' && peugeot208ActiveEtg5Profile(type)
    return recommendMarket({ ...profile, ...(resolved || {}) }, marketItems, manualMarketIds)
  }, [marketItems, manualMarketIds, profile, slug, type, view])
  const selected = recommendation?.selected
  const selectedIds = selected?.items.map(item => item.id) ?? []
  const reviewItems = (marketItems ?? []).filter(item => item.assessment === 'technical-match'
    && item.availability === 'active' && item.group === 'priority' && !recommendation?.mismatches.includes(item.url))
    .sort((a, b) => (a.amountKurus ?? 0) - (b.amountKurus ?? 0) || a.url.localeCompare(b.url))
  const reviewUrls = [...new Set(reviewItems.flatMap(item => parseManualListingUrl(item.url)?.url ?? []))].slice(0, 3)
  const links = selected ? selectedIds : reviewUrls
  function search(provider: 'arabam' | 'sahibinden' | 'kimbulur', band: number, narrow = true) {
    const arabam = provider === 'arabam'
    const kimbulur = provider === 'kimbulur'
    const params = new URLSearchParams()
    if (Number.isInteger(profile.modelYear)) {
      params.set(arabam ? 'minYear' : kimbulur ? 'yil_min' : 'a5_min', String(profile.modelYear))
      params.set(arabam ? 'maxYear' : kimbulur ? 'yil_max' : 'a5_max', String(profile.modelYear))
    }
    if (profile.mileageKm !== null && Number.isInteger(profile.mileageKm)) {
      params.set(arabam ? 'minkm' : kimbulur ? 'km_min' : 'a4_min', String(Math.max(0, profile.mileageKm - band)))
      params.set(arabam ? 'maxkm' : kimbulur ? 'km_max' : 'a4_max', String(profile.mileageKm + band))
    }
    if (arabam) return 'https://www.arabam.com/ikinci-el/otomobil/' + slug + (peugeot ? '-1-2-puretech-active-benzin' + (narrow ? '-yari-otomatik' : '') : '') + '?' + params
    if (kimbulur) {
      if (peugeot) {
        params.set('q', 'Active 1.2 PureTech ETG5')
        params.set('yakit', 'benzin')
        params.set('vites', 'otomatik')
        params.set('kasa', 'hatchback')
      }
      return 'https://www.kimbulur.com/vasita/otomobil/' + [profile.brand, profile.model].map(norm).join('/') + '?' + params
    }
    params.set('query_text', [profile.brand, profile.model, peugeot ? 'Active 1.2 PureTech ETG5' : profile.trim].filter(Boolean).join(' '))
    return 'https://www.sahibinden.com/otomobil?' + params
  }
  const currentAmount = summary?.currentTsb.amountKurus ?? tsbSaved.current
  const historicalAmount = summary?.historicalTsb.amountKurus ?? tsbSaved.historical
  const missingProfile = !vehicle.success
  const packageReady = summary?.currentTsb.status === 'verified' && summary.historicalTsb.status === 'verified' && summary.market.status === 'verified'
  const profileInputs = <fieldset className="vl-fields" disabled={busy}>
    {!fields.has('model') && <label className="form-field">Model<input value={profile.model} maxLength={120}
      onChange={event => { setProfile(previous => ({ ...previous, model: event.target.value })); setSummary(undefined) }} /></label>}
    {Object.entries(labels).filter(([key]) => !report.fields.some(field => field.key === key) && !(report.powertrainResolution && (key === 'engine' || key === 'fuel')))
      .map(([key, label]) => <label className="form-field" key={key}>{label}
        <input maxLength={120} value={profile[key as keyof typeof labels]}
          onChange={event => { setProfile(previous => ({ ...previous, [key]: event.target.value })); setSummary(undefined) }} />
      </label>)}
  </fieldset>
  const vehicleTitle = [profile.brand, profile.model, Number.isFinite(profile.modelYear) ? profile.modelYear : null].filter(Boolean).join(' · ')
  return <section className="vl-surface vl-content" aria-label="Araştırma kanıtları">
    {view === 'tsb' && <>
      <header className="vl-section-heading"><div><h2>TSB kasko değerleri</h2><p>{vehicleTitle}</p></div></header>
      <dl className="vl-metrics">
        <div><dt>Güncel TSB</dt><dd>{currentAmount == null ? 'Kanıt bekliyor' : money.format(currentAmount / 100)}</dd></div>
        <div><dt>Kaza tarihli TSB{report.accidentDate && ' · ' + report.accidentDate.split('-').reverse().join('.')}</dt>
          <dd>{historicalAmount == null ? 'Kanıt bekliyor' : money.format(historicalAmount / 100)}</dd></div>
      </dl>
      {!report.accidentDate && <p className="vl-notice">Kaza tarihi doğrulanamadığı için tarihsel sorgu yapılamıyor.</p>}
      <div className="vl-inline-form">
        <label className="form-field">TSB dönemi<select aria-label="TSB dönemi" disabled={busy} value={mode} onChange={event => {
          setMode(event.target.value === 'current' ? 'current' : 'historical'); setCandidates([]); setBrowser(false)
        }}><option value="current">Güncel</option><option value="historical" disabled={!report.accidentDate}>Kaza tarihi</option></select></label>
        {desktopCapture() && <button className="button button--primary" disabled={busy || !tsb.success} onClick={() => liveTsb()}>Canlı TSB sorgula</button>}
        <button className="button button--secondary" disabled={busy || !tsb.success} onClick={() => setBrowser(value => !value)}>TSB tarayıcı kanıtı</button>
      </div>
      {!tsb.success && <p className="vl-notice">Sorgu için marka, araç tipi ve model yılı doğrulanmış olmalı. Araç kodu girildiyse biçimini kontrol edin.</p>}
      {candidates.length > 0 && <div className="vl-actions"><span>TSB listesinden uygun araç tipini seçin</span>
        {candidates.map(candidate => <button className="button button--secondary" disabled={busy} key={candidate.id} onClick={() => liveTsb(candidate.id)}>{candidate.label}</button>)}</div>}
      <details><summary>İleri düzey TSB seçenekleri</summary>
        <label className="form-field vl-narrow">TSB araç kodu<input disabled={busy} placeholder="Biliniyorsa girin" value={code}
          onChange={event => { setCode(event.target.value); setSummary(undefined); setTsbSaved({}); setCandidates([]) }} /></label>
      </details>
      {browser && tsb.success && <TsbBrowserCapture key={mode} query={tsb.data} busy={busy} save={(capture, done) => {
        void run(async signal => { await saveTsb(capture, signal); done() })
      }} />}
    </>}
    {view === 'market' && <>
      <header className="vl-section-heading"><div><h2>Rayiç emsalleri</h2><p>{vehicleTitle}{profile.mileageKm !== null && ' · ' + profile.mileageKm.toLocaleString('tr-TR') + ' km'}</p></div></header>
      {summary && <>
        <div className="vl-callout"><strong>Emsal · {summary.market.count ?? 0}/3</strong>
          {summary.market.reviewCount ? <span>İnceleme bekleyen ilan · {summary.market.reviewCount}</span> : null}
          {summary.market.mileageComparison === 'unknown' && <span>Kilometre karşılaştırması doğrulanamadı.</span>}</div>
        {summary.comparables?.length ? <div className="table-scroll"><table className="case-table vl-table vl-comparison">
          <thead><tr><th>Kaynak ilan</th><th>Satış fiyatı</th><th>Kilometre</th><th>Km farkı</th></tr></thead>
          <tbody>{summary.comparables.map(item => {
            const source = parseManualListingUrl(item.url)
            const distance = profile.mileageKm === null ? null : Math.abs(item.mileageKm - profile.mileageKm)
            return source && <tr key={item.url}><td><a href={source.url} target="_blank" rel="noreferrer">{new URL(source.url).hostname.replace(/^www\./u, '')} · {source.id}</a></td>
              <td>{money.format(item.priceKurus / 100)}</td><td>{item.mileageKm.toLocaleString('tr-TR')} km</td>
              <td>{distance === null ? 'Bilinmiyor' : distance.toLocaleString('tr-TR') + ' km'}</td></tr>
          })}</tbody>
        </table></div> : null}
        {summary.market.statistics && <dl className="vl-metrics">
          <div><dt>Medyan</dt><dd>{money.format((summary.market.amountKurus ?? 0) / 100)}</dd></div>
          <div><dt>Ortalama</dt><dd>{money.format(summary.market.statistics.averageKurus / 100)}</dd></div>
          <div><dt>En düşük – en yüksek</dt><dd>{money.format(summary.market.statistics.minKurus / 100)} – {money.format(summary.market.statistics.maxKurus / 100)}</dd></div>
          <div><dt>Fiyat farkı</dt><dd>{money.format(summary.market.statistics.spreadKurus / 100)} · %{summary.market.statistics.spreadPercent.toLocaleString('tr-TR')}</dd></div>
        </dl>}
      </>}
      <details open={profileExpanded} onToggle={event => setProfileExpanded(event.currentTarget.open)}><summary>Araç ve karşılaştırma bilgileri</summary>
        <p className="vl-muted">{[profile.trim, profile.engine, profile.fuel, profile.transmission, profile.body].filter(Boolean).join(' · ')}</p>
        {profileInputs}
      </details>
      <div className="vl-actions">
        <button className="button button--secondary" disabled={busy} onClick={discover}>KimBulur emsal adaylarını ara</button>
        {links.length > 1 && <button className="button button--secondary" onClick={() => {
          for (const link of links) {
            const url = parseManualListingUrl(link)?.url
            if (url) window.open(url, '_blank', 'noopener,noreferrer')
          }
        }}>{selected ? 'Önerilen ilanları aç' : 'Öncelikli inceleme ilanlarını aç'}</button>}
      </div>
      {marketMessage && <p role="status">{marketMessage}</p>}
      {recommendation && <div aria-label="Emsal seçim özeti">
        {selected ? <>
          <p>Üç ilan arasındaki fiyat farkı <strong>{price(selected.stats.spread)} ({percent.format(selected.stats.spreadPercent / 100)})</strong>.
            Aralık {price(selected.stats.min)}–{price(selected.stats.max)} · Medyan {price(selected.stats.median)} · Ortalama {price(selected.stats.average)}.</p>
          <p>Uygun havuz medyanı {price(recommendation.poolMedian!)} · ±{recommendation.band.toLocaleString('tr-TR')} km bandı.
            {recommendation.manual ? ' Yedek seçiminiz uygun havuz medyanını kapsıyor.'
              : ' Öneri, önce yakın kilometre bandını, ardından dar fiyat aralığını ve havuz medyanına yakınlığı gözetir.'}</p>
          {recommendation.weakSample && <p>Uygun fiyat sayısı az. Belirgin aykırılık güvenilir biçimde değerlendirilemiyor.</p>}
          <p>Son kayıtlı kaynak bilgileri kullanıldı. İlanların bağımsızlığını ve satış koşullarını kaynakta teyit edin.</p>
          {recommendation.manual && <button className="text-button" onClick={() => setManualMarketIds(undefined)}>İlk öneriye dön</button>}
        </> : <>
          <p><strong>Uygun üçlü için yeterli emsal yok.</strong> Fiyatı ve hasar bilgisi yeterli olan bağımsız aday sayısı {recommendation.eligibleCount}.</p>
          {recommendation.preliminary && <p>±50.000 km ön eleme medyanı {price(recommendation.preliminary.median)} ({recommendation.preliminary.count} ilan).
            Açık kaynak koşulları nedeniyle bu değer piyasa rayici olarak kullanılamaz.</p>}
        </>}
        {!!recommendation.outliers.length && <p>Uygun havuzun çeyrekler arası aralığına göre {recommendation.outliers.length} fiyat aykırı incelemesine ayrıldı.</p>}
      </div>}
      {!!marketItems?.length && <ul role="list" className="vl-result-list" aria-label="Kayıtlı emsal adayları">{[...marketItems].sort((a, b) =>
        Number(selectedIds.includes(b.url)) - Number(selectedIds.includes(a.url))
        || (!selected ? Number(b.group === 'priority') - Number(a.group === 'priority') : 0)
        || (a.approval?.capture.priceKurus ?? a.amountKurus ?? 0) - (b.approval?.capture.priceKurus ?? b.amountKurus ?? 0),
      ).map(item => {
        const source = parseManualListingUrl(item.url)
        if (!source) return null
        const candidateVehicle = item.approval?.capture.vehicle ?? item.vehicle
        const amount = item.approval?.capture.priceKurus ?? item.amountKurus
        const mileage = item.approval?.capture.vehicle.mileageKm ?? item.mileageKm ?? candidateVehicle?.mileageKm
        const distance = mileage == null || profile.mileageKm === null ? null : Math.abs(mileage - profile.mileageKm)
        const recommended = selectedIds.includes(item.url)
        const mismatch = recommendation?.mismatches.includes(item.url)
        const excluded = item.assessment === 'excluded' || mismatch
        const status = item.availability === 'removed' ? 'Yayından kalkmış' : mismatch ? 'Elenmiş · Teknik uyumsuzluk' : excluded ? 'Elenmiş'
          : recommended ? 'İnceleme için önerildi' : recommendation?.outliers.includes(item.url) ? 'Fiyat aykırı · İnceleme bekliyor'
            : recommendation?.reserves.some(offer => offer.id === item.url) ? 'Uygun yedek'
              : !selected && reviewItems.includes(item) ? 'Öncelikli inceleme' : 'İnceleme bekliyor'
        const replacements = recommended ? recommendation?.reserves.filter(offer => recommendation.replace(item.url, offer.id)) : undefined
        const evidence = item.evidenceSha256 || [...(summary?.evidenceUrls ?? []), ...savedEvidence].some(url => {
          const proof = parseManualListingUrl(url)
          return proof?.provider === source.provider && proof.id === source.id
        })
        const filed = filedSources.some(url => {
          const entry = parseManualListingUrl(url)
          return entry?.provider === source.provider && entry.id === source.id
        })
        return <li key={source.url}>
          <a href={source.url} target="_blank" rel="noreferrer">{item.title ?? source.id}</a>
          <div>{source.provider} · {status}{item.approval && ' · Operatör onayı kayıtlı'} · {evidence ? 'PNG kayıtlı' : 'PNG kanıtı bekliyor'}{filed && ' · Pakete dahil'}</div>
          <div>{[candidateVehicle?.model, candidateVehicle?.trim, candidateVehicle?.engine, candidateVehicle?.transmission, candidateVehicle?.modelYear,
            mileage == null ? null : mileage.toLocaleString('tr-TR') + ' km',
            distance === null ? null : 'fark ' + distance.toLocaleString('tr-TR') + ' km',
            amount ? price(amount) : null].filter(Boolean).join(' · ')}</div>
          {candidateVehicle?.damageHistory && <div>{candidateVehicle.damageHistory}</div>}
          {item.reason && <div>{item.reason}</div>}
          {item.availability === 'restricted' && <div>Sağlayıcı ayrıntıya erişimi kısıtladı.</div>}
          {item.approval?.capture.reviewNote && <div>Operatör gerekçesi · {item.approval.capture.reviewNote}</div>}
          {storageReady && !excluded && item.availability !== 'removed' && <button className="text-button" onClick={() => onListingUrl(source.url)}>Adayı incele</button>}
          {!!replacements?.length && <label className="form-field">Yedekle değiştir
            <select aria-label={`${item.title ?? source.id} için yedekle değiştir`} value="" onChange={event => {
              const replacement = recommendation?.replace(item.url, event.target.value)
              if (replacement) setManualMarketIds(replacement.items.map(offer => offer.id))
            }}>
              <option value="">Yedek seçin</option>
              {replacements.map(offer => <option key={offer.id} value={offer.id}>
                {marketItems.find(entry => entry.url === offer.id)?.title ?? parseManualListingUrl(offer.id)?.id} · {price(offer.amount)}
              </option>)}
            </select>
          </label>}
        </li>
      })}</ul>}
      {/^[a-z0-9]+(?:-[a-z0-9]+)+$/u.test(slug) && <div className="vl-actions" aria-label="Kullanıcı destekli filtreli arama">
        <a className="button button--secondary" href={search('arabam', 50_000)} target="_blank" rel="noreferrer">Arabam’da ara</a>
        <a className="button button--secondary" href={search('sahibinden', 50_000)} target="_blank" rel="noreferrer">Sahibinden’de ara</a>
        <a className="button button--secondary" href={search('kimbulur', 50_000)} target="_blank" rel="noreferrer">KimBulur’da ara</a>
        {peugeot && <a href={search('arabam', 50_000, false)} target="_blank" rel="noreferrer">Arabam · Şanzımanı ayrıntıda kontrol et</a>}
        <details><summary>±100.000 km ile ara</summary><div className="vl-actions">
          <a href={search('arabam', 100_000)} target="_blank" rel="noreferrer">Arabam</a>
          <a href={search('sahibinden', 100_000)} target="_blank" rel="noreferrer">Sahibinden</a>
          <a href={search('kimbulur', 100_000)} target="_blank" rel="noreferrer">KimBulur</a>
          {peugeot && <a href={search('arabam', 100_000, false)} target="_blank" rel="noreferrer">Arabam · Şanzımanı ayrıntıda kontrol et</a>}
        </div></details>
      </div>}
      {storageReady && <label className="form-field">İlan bağlantısı<input placeholder="İlanın ayrıntı sayfasının bağlantısı" value={listingUrl} disabled={busy} onChange={event => onListingUrl(event.target.value)} /></label>}
      {listingUrl.trim() && !listing && <p className="vl-notice">Desteklenen bir ilan bağlantısı girin.</p>}
      {storageReady && listing && !savedCandidate && <button className="button button--secondary vl-fit" disabled={busy} onClick={() => {
        void run(async signal => {
          const result = await send({ action: 'market-candidates', items: [{
            url: listing.url, channel: 'operator', assessment: 'review',
          }] }, valueLossMarketCandidatesSchema, signal)
          setMarketItems(result.items)
        })
      }}>Aday olarak kaydet</button>}
      {listing && missingProfile && <p className="vl-notice">İlanı karşılaştırmadan önce eksik araç bilgilerini tamamlayın.</p>}
      {storageReady && listing && vehicle.success && <MarketCaptureForm key={listing.url}
        url={listing.url} vehicle={vehicle.data} candidate={savedCandidate ?? (listingCandidate && { ...listingCandidate, url: listing.url })} approval={savedCandidate?.approval?.capture}
        {...(canApprove ? { onApprove: (capture: CaseResearchMarketApproval, clear: () => void) => {
          void run(async signal => {
            setMarketItems((await send({ action: 'listing-approval', vehicle: vehicle.data, ...(type ? { type } : {}), capture }, valueLossMarketCandidatesSchema, signal)).items)
            clear()
          })
        } } : {})}
        disabled={busy} onSave={(capture, clear) => {
        const observedAt = new Date().toISOString()
        void run(async signal => {
          await send({ action: 'listing', capture, observedAt }, savedListingSchema, signal)
          setSavedEvidence(previous => [...previous, capture.url])
          clear(); onListingUrl(''); setSummary(undefined); setMessage('İlan kanıtı kaydedildi.')
        })
      }} />}
      {storageReady && <button className="button button--secondary vl-fit" disabled={busy || missingProfile} onClick={() => verify()}>Kayıtlı kanıtları doğrula</button>}
    </>}
    {view === 'damage' && <>
      <header className="vl-section-heading"><div><h2>Hasar aidiyeti</h2><p>Özgün raporda talep aracına ait hasar satırlarının bulunduğu sayfaları doğrulayın.</p></div></header>
    {canApprove ? <fieldset className="vl-fields" disabled={busy}>
      {([['page', 'Kaynak sayfa'], ['firstTablePage', 'İlk hasar sayfası'], ['lastTablePage', 'Son hasar sayfası']] as const).map(([key, label]) =>
        <label className="form-field" key={key}>{label}<input type="number" min={1} max={40} value={damageReview[key]}
          onChange={event => setDamageReview(previous => ({ ...previous, [key]: event.target.value, confirmed: false }))} /></label>)}
      <label className="form-field vl-wide-field">Özgün rapordaki kaynak ifade<input maxLength={120} value={damageReview.excerpt}
        onChange={event => setDamageReview(previous => ({ ...previous, excerpt: event.target.value, confirmed: false }))} /></label>
      <label className="vl-check"><input type="checkbox" checked={damageReview.confirmed} onChange={event => setDamageReview(previous => ({ ...previous, confirmed: event.target.checked }))} />
        {' '}Bu hasar satırlarını seçilen talep aracıyla özgün rapordan karşılaştırdım.</label>
      <button className="button button--secondary" disabled={!damageReview.confirmed || !damageReview.page || !damageReview.firstTablePage
        || !damageReview.lastTablePage || damageReview.excerpt.trim().length < 5} onClick={() => void run(async signal => {
        const result = await send({ action: 'bind-damage', confirmed: true, excerpt: damageReview.excerpt,
          page: Number(damageReview.page), firstTablePage: Number(damageReview.firstTablePage), lastTablePage: Number(damageReview.lastTablePage) },
        valueLossApplicationDamageRecordSchema, signal)
        setDamageRecord(result.name); onDamage(); setMessage('Teknik aidiyet incelemesi dosyalandı.')
      })}>Aidiyet incelemesini kaydet</button>
    </fieldset> : <p className="vl-notice">Aidiyet incelemesini onay yetkisi olan bir kullanıcı kaydedebilir.</p>}

    </>}
    {view === 'filing' && <>
      <header className="vl-section-heading"><h2>Araştırma paketi</h2></header>
      {missingProfile && <details open><summary>Eksik araç bilgilerini tamamlayın</summary>{profileInputs}</details>}
      <dl className="vl-metrics">
        <div><dt>Güncel TSB</dt><dd>{currentAmount == null ? 'Kanıt bekliyor' : money.format(currentAmount / 100)}</dd></div>
        <div><dt>Kaza tarihli TSB</dt><dd>{historicalAmount == null ? 'Kanıt bekliyor' : money.format(historicalAmount / 100)}</dd></div>
        <div><dt>Uygun rayiç emsali</dt><dd>{summary ? `Emsal · ${summary.market.count ?? 0}/3` : 'Doğrulama bekliyor'}</dd></div>
      </dl>
      <div className="vl-actions">
        <button className="button button--secondary" disabled={busy || missingProfile} onClick={() => verify()}>Kayıtlı kanıtları doğrula</button>
        <button className="button button--secondary" disabled={busy || missingProfile} onClick={() => verify(true)}>Kısmi paketi dosyala</button>
        <button className="button button--primary" disabled={busy || missingProfile || !packageReady} onClick={() => verify(false)}>Tam paketi dosyala</button>
      </div>
      {!packageReady && <p className="vl-muted">Tam paket için iki doğrulanmış TSB kaydı ve üç uygun emsal gerekir.</p>}
    </>}
    {busy && <p className="vl-notice" role="status">Araştırma işlemi sürüyor…</p>}
    {message && <p className="vl-notice vl-notice--success" role="status">{message}</p>}
    {error && <p className="vl-notice vl-notice--error" role="alert">{error}</p>}
  </section>
}
