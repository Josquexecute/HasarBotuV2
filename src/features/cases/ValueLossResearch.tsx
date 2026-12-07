import { useEffect, useRef, useState } from 'react'
import { FileSearch, Folder, LoaderCircle } from 'lucide-react'
import {
  caseResearchBindingInput, caseResearchBindingRecordName, caseResearchEvidenceInput, caseResearchPowertrainResolution, caseResearchTsbQuery,
  parseListingUrl, parseManualListingUrl, peugeot208ActiveEtg5Profile, type CaseFolderListing, type CaseResearchEvidenceResult,
  type CaseResearchReportResult, type CaseResearchTsbCapture, type CaseResearchTsbQuery,
} from '@hasarbotu/contracts'
import { useSession } from '../../app/sessionContext'
import { canUsePermission } from '../../app/permissions'
import { browseCaseFiles } from './caseFileApi'
import { ResearchRequestError, valueLossResearchPort, type ValueLossResearchPort, type MarketCandidate } from './valueLossResearchApi'
import { MarketCaptureForm } from './MarketCaptureForm'
import { TsbBrowserCapture } from './TsbBrowserCapture'

type Folder = { path: string[]; listing: CaseFolderListing }
type Selection = { path: string[]; version: number }
type TsbStep = 'currentTsb' | 'historicalTsb'
type TsbCandidate = { id: string; label: string }
type PendingTsb = { key: string; capture: CaseResearchTsbCapture }
type DesktopCapture = { status: 'captured'; capture: CaseResearchTsbCapture }
  | { status: 'restricted'; httpStatus?: number; resource?: 'page' | 'query' }
  | { status: 'candidates'; candidates: TsbCandidate[] }
  | { status: 'unavailable'; field: 'brand' | 'modelYear' | 'type' }
  | { status: 'timeout' | 'cancelled' }
type DesktopTsb = { capture(id: string, query: CaseResearchTsbQuery): Promise<DesktopCapture>; cancel(id: string): Promise<void> }
const desktopTsb = () => (window as Window & { hasarbotuTsbResearch?: DesktopTsb }).hasarbotuTsbResearch
function reusableTsb(previous: PendingTsb | undefined, key: string) {
  return previous?.key === key && Date.now() - Date.parse(previous.capture.observedAt) <= 120_000
    ? previous.capture : undefined
}
const editableFields = {
  brand: 'Marka', model: 'Model', modelYear: 'Model yılı', trim: 'Donanım', engine: 'Motor', fuel: 'Yakıt',
  transmission: 'Şanzıman', body: 'Kasa tipi', mileageKm: 'Kilometre', damageHistory: 'Hasar geçmişi',
  code: 'TSB araç kodu', type: 'TSB tam tip adı',
} as const
type Field = keyof typeof editableFields
const empty = Object.fromEntries(Object.keys(editableFields).map(key => [key, ''])) as Record<Field, string>
const roles = { insured: 'Sigortalı araç', victim: 'Mağdur araç', counterparty: 'Karşı araç', claimant: 'Raporda tazminat talep edilen araç' }
const reportFields = { brand: 'Marka', type: 'Rapordaki tip', trim: 'Donanım', modelYear: 'Model yılı', mileage: 'Kilometre', model: 'Model', engine: 'Motor', fuel: 'Yakıt', transmission: 'Şanzıman', body: 'Kasa', plate: 'Plaka', registrationDate: 'Trafiğe çıkış', usage: 'Kullanım şekli', marketValue: 'Rapordaki piyasa değeri', faultCandidate: 'Kusur oranı (%)' }
const amount = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' })
const number = new Intl.NumberFormat('tr-TR')
function formatReportField(key: keyof typeof reportFields, value: string) {
  if (key === 'mileage' && /^\d+$/u.test(value)) return number.format(Number(value)) + ' km'
  if (key === 'registrationDate' && /^\d{4}-\d{2}-\d{2}$/u.test(value)) return value.split('-').reverse().join('.')
  if (key === 'marketValue') {
    const match = /^(?:₺\s*)?(\d+|\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?\s*(?:TL)?$/iu.exec(value.trim())
    if (match) return amount.format(Number(match[1]!.replaceAll('.', '') + '.' + (match[2] ?? '00')))
  }
  return value
}
const searchSlug = (value: string) => {
  const slug = value.trim().toLocaleLowerCase('tr-TR').normalize('NFD')
    .replace(/\p{M}/gu, '').replaceAll('ı', 'i').replace(/\s+/gu, '-')
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(slug) ? slug : ''
}

export function ValueLossResearch({ caseId, caseDate, plate, onApply, port = valueLossResearchPort, browse = browseCaseFiles }: {
  caseId: string; caseDate: string; plate: string;
  onApply(result: CaseResearchReportResult): boolean
  port?: ValueLossResearchPort
  browse?: typeof browseCaseFiles
}) {
  const { reportUnauthorized, user } = useSession()
  const draftKey = `hasarbotu-research-v1:${user?.organizationId}:${user?.id}:${caseId}`
  const canSave = canUsePermission(user, 'documents_write', ['admin', 'expert', 'case_manager', 'secretary'])
  const [folder, setFolder] = useState<Folder>()
  const [reportSelection, selectReport] = useState<Selection>()
  const [evidenceSelection, selectEvidence] = useState<Selection>()
  const [operatorVehicle, setOperatorVehicle] = useState('')
  const [source, setSource] = useState<Selection>()
  const [resolution, setResolution] = useState({ sourceKind: 'registration', page: '', engine: '', fuel: '', type: '', reason: '', confirmed: false })
  const [report, setReport] = useState<CaseResearchReportResult>()
  const [evidence, setEvidence] = useState<CaseResearchEvidenceResult>()
  const [liveTsb, setLiveTsb] = useState<Partial<Pick<CaseResearchEvidenceResult, TsbStep>>>({})
  const [discoveries, setDiscoveries] = useState<MarketCandidate[]>()
  const [steps, setSteps] = useState<Partial<Record<TsbStep, string>>>({})
  const [tsbOptions, setTsbOptions] = useState<{ step: TsbStep; candidates: TsbCandidate[] }>()
  const [desktopRestricted, setDesktopRestricted] = useState(false)
  const [browserStep, setBrowserStep] = useState<TsbStep>()
  const [binding, setBinding] = useState({ page: '', firstTablePage: '', lastTablePage: '', excerpt: '', confirmed: false })
  const [bindingRecords, setBindingRecords] = useState<string[]>([])
  const [bindingRecord, setBindingRecord] = useState('')
  const pendingTsb = useRef<Partial<Record<TsbStep, PendingTsb>>>({})
  const [vehicle, setVehicle] = useState(() => {
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(draftKey) ?? 'null') as Partial<typeof empty> | null
      return Object.fromEntries(Object.keys(empty).map(key => {
        const value = saved?.[key as Field]
        return [key, typeof value === 'string' ? value.slice(0, 120) : '']
      })) as typeof empty
    } catch { return { ...empty } }
  })
  const [initialInferred] = useState<Partial<Record<Field, string>>>(() => {
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(draftKey + ':inferred') ?? '{}') as Record<string, unknown>
      return Object.fromEntries(Object.keys(empty).flatMap(key =>
        typeof saved[key] === 'string' ? [[key, saved[key]]] : []))
    } catch { return {} }
  })
  const inferred = useRef(initialInferred)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [listingUrl, setListingUrl] = useState(() => {
    try { return parseListingUrl(window.sessionStorage.getItem(draftKey + ':listing') ?? '')?.url ?? '' }
    catch { return '' }
  })
  const [picker, setPicker] = useState<'report' | 'evidence' | 'resolution'>()
  const current = useRef<AbortController | null>(null)
  const locked = useRef(false)
  useEffect(() => () => { current.current?.abort(); current.current = null }, [])
  useEffect(() => {
    try {
      window.sessionStorage.setItem(draftKey, JSON.stringify(vehicle))
      window.sessionStorage.setItem(draftKey + ':inferred', JSON.stringify(inferred.current))
    } catch { /* Current inputs stay available. */ }
  }, [draftKey, vehicle])

  async function run(job: (signal: AbortSignal) => Promise<void>) {
    if (locked.current) return
    locked.current = true
    const controller = new AbortController()
    current.current = controller
    setBusy(true)
    setMessage('')
    try { await job(controller.signal) } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof ResearchRequestError && error.status === 401) reportUnauthorized()
      setMessage(error instanceof ResearchRequestError ? error.message : 'İşlem tamamlanamadı. Yeniden deneyin.')
    } finally {
      locked.current = false
      if (current.current === controller) setBusy(false)
    }
  }

  function list(path: string[], mode: NonNullable<typeof picker>, version?: number) {
    void run(async signal => {
      const result = await browse({ action: 'list', caseId, path, ...(version === undefined ? {} : { locationVersion: version }) })
      if (signal.aborted) return
      if (result.kind !== 'listed') {
        setMessage(result.kind === 'error' ? result.message : 'Klasör açılamadı.')
        return
      }
      setFolder({ listing: result, path })
      setPicker(mode)
    })
  }

  function inspect(selection: Selection, confirmCaseVehicle: boolean,
    operatorSelection?: { vehicleIndex: number; reportSha256: string; confirmed: true }) {
    void run(async signal => {
      const response = await port.report(caseId, { ...selection, confirmCaseVehicle, ...(operatorSelection ? { operatorSelection } : {}) }, signal)
      if (signal.aborted) return
      selectReport(selection)
      setReport(response)
      setOperatorVehicle('')
      setSource(undefined)
      setResolution({ sourceKind: 'registration', page: '', engine: '', fuel: '', type: '', reason: '', confirmed: false })
      setEvidence(undefined)
      setDiscoveries(undefined)
      setLiveTsb({})
      setSteps({})
      setTsbOptions(undefined)
      setBrowserStep(undefined)
      setBinding({ page: '', firstTablePage: '', lastTablePage: '', excerpt: '', confirmed: false })
      setBindingRecord('')
      pendingTsb.current = {}
      setPicker(undefined)
      const next = { ...vehicle }
      for (const key of Object.keys(empty) as Field[]) {
        if (next[key] === inferred.current?.[key]) next[key] = ''
      }
      const values: Partial<Record<Field, string>> = {}
      for (const field of response.fields) {
        const key = (field.key === 'mileage' ? 'mileageKm' : field.key) as Field
        if (!(key in next) || next[key]) continue
        next[key] = field.value
        values[key] = field.value
      }
      inferred.current = values
      setVehicle(next)
    })
  }

  const powertrainConflict = Boolean(report?.powertrainConflict?.length && !report.powertrainResolution)
  const resolutionInput = caseResearchPowertrainResolution.safeParse({
    ...resolution, sourcePath: source?.path, reportSha256: report?.sha256, page: Number(resolution.page),
  })
  function savePowertrain() {
    if (!reportSelection || !report || !resolutionInput.success || source?.version !== reportSelection.version) return
    const vehicleIndex = report.vehicles.findIndex(candidate => candidate.selected)
    if (vehicleIndex === -1) return
    void run(async signal => {
      const input = {
        ...reportSelection, confirmCaseVehicle: report.target === 'matched',
        ...(report.target !== 'matched' ? { operatorSelection: { vehicleIndex, reportSha256: report.sha256, confirmed: true as const } } : {}),
        powertrainResolution: resolutionInput.data,
      }
      const response = await port.report(caseId, input, signal)
      if (signal.aborted || !response.powertrainResolution) return
      const { engine, fuel, type } = response.powertrainResolution
      setReport(response)
      setVehicle(previous => ({ ...previous, engine, fuel, type, code: '' }))
      Object.assign(inferred.current, { engine, fuel, type, code: '' })
      setEvidence(undefined)
      setLiveTsb({})
      setSteps({})
      setTsbOptions(undefined)
      setDiscoveries(undefined)
      setBrowserStep(undefined)
      pendingTsb.current = {}
      setMessage('Motor ve yakıt doğrulaması kaynak belgeye bağlı olarak kaydedildi.')
    })
  }
  const dateConflict = report?.accidentDateConflict || Boolean(report?.accidentDate && caseDate && report.accidentDate !== caseDate)
  const listing = parseManualListingUrl(listingUrl)
  const knownListing = parseListingUrl(listingUrl)
  const matched = !report?.totalLossPage && (report?.target === 'matched' || report?.target === 'operator_confirmed' || report?.target === 'technical_pilot') && !dateConflict
  const reportBrand = report?.fields.find(field => field.key === 'brand')?.value ?? ''
  const reportYear = report?.fields.find(field => field.key === 'modelYear')?.value
  const reportType = report?.powertrainResolution?.type ?? report?.fields.find(field => field.key === 'type')?.value
  const brandSlug = searchSlug(reportBrand)
  const modelSlug = searchSlug(vehicle.model)
  const searchName = brandSlug && brandSlug === searchSlug(vehicle.brand) && modelSlug
    ? `${reportBrand} ${vehicle.model.trim()}` : ''
  const bindingInput = evidenceSelection && reportSelection && report && caseResearchBindingInput.safeParse({
    ...evidenceSelection, reportPath: reportSelection.path, reportSha256: report.sha256,
    ...(report.operatorRecord ? { operatorRecord: report.operatorRecord } : {}),
    ...binding, page: Number(binding.page), firstTablePage: Number(binding.firstTablePage), lastTablePage: Number(binding.lastTablePage),
  })
  const marketVehicle = caseResearchEvidenceInput.shape.vehicle.safeParse(powertrainConflict ? null : {
    brand: vehicle.brand, model: vehicle.model, modelYear: Number(vehicle.modelYear), trim: vehicle.trim,
    engine: vehicle.engine, fuel: vehicle.fuel, transmission: vehicle.transmission, body: vehicle.body,
    mileageKm: vehicle.mileageKm.trim() === '' ? null : Number(vehicle.mileageKm), damageHistory: vehicle.damageHistory,
  })
  const evidenceInput = evidenceSelection && marketVehicle.success && caseResearchEvidenceInput.safeParse({
    ...evidenceSelection, code: vehicle.code.trim() || undefined, type: vehicle.type.trim() || undefined,
    vehicle: marketVehicle.data,
  })
  const completeEvidence = Boolean(evidence && Object.values(evidence).every(value => value.status === 'verified'))
  const canSavePackage = canSave && reportSelection && evidenceInput && evidenceInput.success && evidence
    && Object.values(evidence).some(value => value.status === 'verified' || (value.count ?? 0) > 0)
  const listingCandidate = discoveries?.find(item => item.url === listing?.url)

  function savePackage(finalAcceptance: boolean) {
    if (!report || !reportSelection || !evidenceInput || !evidenceInput.success || !canSavePackage) return
    void run(async signal => {
      const name = await port.save(caseId, { ...evidenceInput.data, reportPath: reportSelection.path, reportSha256: report.sha256,
        ...(report.operatorRecord ? { operatorRecord: report.operatorRecord } : {}),
        ...(report.powertrainResolution ? { powertrainRecord: report.powertrainResolution.record } : {}),
        ...(bindingRecord ? { bindingRecord } : {}),
        ...(completeEvidence ? {} : { partial: true as const }),
        ...(finalAcceptance ? { finalAcceptance: true as const } : {}) }, signal)
      if (!signal.aborted) setMessage(finalAcceptance ? `Nihai vaka kabul paketi kaydedildi: ${name}` : `Araştırma paketi kaydedildi: ${name}`)
    })
  }
  const update = (key: Field, value: string) => {
    const resetCode = ['brand', 'type', 'modelYear'].includes(key) && vehicle.code === inferred.current?.code
    if (inferred.current) {
      delete inferred.current[key]
      if (resetCode) delete inferred.current.code
    }
    setVehicle(previous => ({ ...previous, ...(resetCode ? { code: '' } : {}), [key]: value }))
    setEvidence(undefined)
    if (['brand', 'code', 'type', 'modelYear'].includes(key)) {
      setLiveTsb({})
      setSteps({})
      setTsbOptions(undefined)
    }
    setDiscoveries(undefined)
  }
  function applyTsbCode(code: string) {
    if (vehicle.code || !inferred.current) return
    inferred.current.code = code
    setVehicle(previous => ({ ...previous, code }))
  }

  const tsbQuery = (step: TsbStep, optionId?: string) => caseResearchTsbQuery.safeParse(
    powertrainConflict || !matched || !reportBrand || !reportType || !reportYear ? null : {
    vehicle: { brand: reportBrand, code: vehicle.code.trim() || undefined, type: reportType, modelYear: Number(reportYear) },
    period: step === 'currentTsb' ? { kind: 'current' } : { kind: 'historical', day: caseDate },
    ...(optionId ? { optionId } : {}),
  })
  const browserQuery = browserStep && tsbQuery(browserStep)
  async function captureTsb(signal: AbortSignal, step: TsbStep, optionId?: string) {
    const bridge = desktopTsb()
    const selection = evidenceSelection
    const query = tsbQuery(step, optionId)
    const saveTsb = port.saveTsb
    if (!bridge || desktopRestricted || !selection || !query.success || !saveTsb || !matched) return
    const key = JSON.stringify([query.data, selection])
    if (signal.aborted) return
    const id = crypto.randomUUID()
    const cancel = () => { void bridge.cancel(id).catch(() => undefined) }
    signal.addEventListener('abort', cancel, { once: true })
    const mark = (message: string) => setSteps(previous => ({ ...previous, [step]: message }))
    setTsbOptions(undefined)
    try {
      const cached = reusableTsb(pendingTsb.current[step], key)
      mark(cached ? 'Kaydediliyor…' : 'TSB sorgulanıyor…')
      const result = cached ? { status: 'captured' as const, capture: cached } : await bridge.capture(id, query.data)
      if (signal.aborted) return
      if (result.status === 'candidates') {
        setTsbOptions({ step, candidates: result.candidates })
        mark('Araç tipi adayını seçin.')
        return 'paused'
      }
      if (result.status === 'unavailable') {
        mark(`TSB listesinde doğrulanan ${result.field === 'modelYear' ? 'model yılı' : result.field === 'brand' ? 'marka' : 'araç tipi'} için tekil eşleşme bulunamadı.`)
        return
      }
      if (result.status !== 'captured') {
        if (result.status === 'restricted') {
          setDesktopRestricted(true)
          setBrowserStep(step)
        }
        mark(result.status === 'restricted' ? `TSB erişimi kısıtladı${result.httpStatus ? ` (HTTP ${result.httpStatus})` : ''}.`
          : result.status === 'timeout' ? 'Zaman aşımı.' : 'İptal edildi.')
        return result.status === 'restricted' ? 'paused' : undefined
      }
      pendingTsb.current[step] = { key, capture: result.capture }
      mark('Doğrulanıyor ve kaydediliyor…')
      const saved = await saveTsb(caseId, { ...selection, capture: result.capture }, signal)
      if (!signal.aborted) {
        delete pendingTsb.current[step]
        applyTsbCode(result.capture.vehicle.code)
        setLiveTsb(previous => ({ ...previous, [step]: saved }))
        setEvidence(undefined)
        mark(saved.amountKurus ? `Kaydedildi · ${amount.format(saved.amountKurus / 100)}` : 'Kaydedildi.')
        return saved
      }
    } catch (error) {
      if (!signal.aborted) {
        if (error instanceof ResearchRequestError && error.code === 'research_source_restricted') {
          setDesktopRestricted(true)
          setBrowserStep(step)
          mark(error.message)
          return 'paused'
        } else mark('Tamamlanamadı. Bu adımı yeniden deneyin.')
      }
      throw error
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }

  function startTsb(step: TsbStep, optionId?: string) {
    void run(async signal => {
      const saved = optionId ? undefined : await restoreEvidence(signal)
      if (saved?.[step].status !== 'verified') await captureTsb(signal, step, optionId)
    })
  }

  const discoveryReady = Boolean(port.discover && matched && !powertrainConflict && searchName
    && Number(vehicle.modelYear) === Number(reportYear))
  const tsbReady = Boolean(desktopTsb() && canSave && !desktopRestricted && evidenceSelection && (
    (tsbQuery('currentTsb').success && liveTsb.currentTsb?.status !== 'verified')
    || (tsbQuery('historicalTsb').success && liveTsb.historicalTsb?.status !== 'verified')))

  async function discoverListings(signal: AbortSignal) {
    if (!discoveryReady || !port.discover) return
    const params = new URL(kimLink(100_000)).searchParams
    const filters = Object.fromEntries(['q', 'yakit', 'vites', 'kasa'].flatMap(key => {
      const value = params.get(key)
      return value ? [[key, value]] : []
    }))
    const items = await port.discover(caseId, { brand: vehicle.brand, model: vehicle.model,
      modelYear: Number(vehicle.modelYear), ...filters, ...(referenceKm === undefined ? {} : { mileageKm: referenceKm }) }, signal)
    if (signal.aborted) return
    const reference = vehicle.mileageKm.trim() ? Number(vehicle.mileageKm) : NaN
    const distance = (item: MarketCandidate) => item.mileageKm !== undefined && Number.isFinite(reference)
      ? Math.abs(item.mileageKm - reference) : Number.MAX_SAFE_INTEGER
    setDiscoveries([...items].sort((left, right) => distance(left) - distance(right)))
  }

  async function restoreEvidence(signal: AbortSignal) {
    if (!evidenceInput || !evidenceInput.success || !evidenceInput.data.code || !evidenceInput.data.type) return
    const query = tsbQuery('currentTsb')
    if (!query.success || query.data.vehicle.brand !== evidenceInput.data.vehicle.brand
      || query.data.vehicle.type !== evidenceInput.data.type || query.data.vehicle.modelYear !== evidenceInput.data.vehicle.modelYear) return
    const saved = await port.evidence(caseId, evidenceInput.data, signal)
    if (signal.aborted || !saved) return
    const verified = {
      ...(saved.currentTsb.status === 'verified' ? { currentTsb: saved.currentTsb } : {}),
      ...(saved.historicalTsb.status === 'verified' ? { historicalTsb: saved.historicalTsb } : {}),
    }
    setLiveTsb(previous => ({ ...previous, ...verified }))
    setSteps(previous => ({ ...previous, ...Object.fromEntries(Object.entries(verified).map(([step, result]) =>
      [step, result.amountKurus ? `Klasörden alındı · ${amount.format(result.amountKurus / 100)}` : 'Klasörden alındı.'])) }))
    setEvidence(saved)
    return saved
  }
  function startResearch() {
    void run(async signal => {
      const saved = tsbReady ? await restoreEvidence(signal) : undefined
      const captured: typeof liveTsb = {}
      if (tsbReady) {
        for (const step of ['currentTsb', 'historicalTsb'] as const) {
          if (signal.aborted) return
          if (liveTsb[step]?.status === 'verified' || saved?.[step].status === 'verified') continue
          const status = await captureTsb(signal, step).catch(error => {
            if (error instanceof ResearchRequestError && error.status === 401) throw error
          })
          if (status === 'paused') break
          if (status) captured[step] = status
        }
      }
      if (!signal.aborted) {
        const outcomes = await Promise.allSettled([
          saved ? Promise.resolve(setEvidence({ ...saved, ...captured })) : evaluateListings(signal, captured),
          discoverListings(signal),
        ])
        for (const outcome of outcomes) if (outcome.status === 'rejected') throw outcome.reason
      }
    })
  }

  async function evaluateListings(signal: AbortSignal, captured: typeof liveTsb = {}) {
    if (!evidenceInput || !evidenceInput.success || signal.aborted) return
    const response = await port.evidence(caseId, { ...evidenceInput.data, scope: 'market' }, signal)
    if (!signal.aborted) setEvidence(previous => ({
      currentTsb: captured.currentTsb ?? liveTsb.currentTsb ?? previous?.currentTsb ?? { status: 'review' },
      historicalTsb: captured.historicalTsb ?? liveTsb.historicalTsb ?? previous?.historicalTsb ?? { status: 'review' },
      market: response.market,
    }))
  }

  const referenceKm = /^\d{1,7}$/u.test(vehicle.mileageKm.trim()) && Number(vehicle.mileageKm) <= 9_899_999
    ? Number(vehicle.mileageKm) : undefined
  const peugeot208ActiveEtg5 = brandSlug === 'peugeot' && modelSlug === '208' && peugeot208ActiveEtg5Profile(reportType)
  const marketTerms = peugeot208ActiveEtg5 ? 'Active 1.2 PureTech ETG5'
    : [vehicle.engine, vehicle.trim].map(term => term.trim()).filter(Boolean).join(' ')
  const kimLink = (band: number) => {
    const params = new URLSearchParams({ yil_min: vehicle.modelYear, yil_max: vehicle.modelYear })
    if (referenceKm !== undefined) {
      params.set('km_min', String(Math.max(0, referenceKm - band)))
      params.set('km_max', String(referenceKm + band))
    }
    if (marketTerms) params.set('q', marketTerms)
    for (const [key, value, options] of [
      ['yakit', searchSlug(vehicle.fuel) === 'hybrid' ? 'Hibrit' : vehicle.fuel,
        ['Benzin', 'Dizel', 'LPG & Benzin', 'Hibrit', 'Plug-in Hibrit', 'Elektrik']],
      ['vites', /^(?:e-?cvt|cvt)$/iu.test(vehicle.transmission.trim()) ? 'Otomatik' : vehicle.transmission,
        ['Manuel', 'Otomatik', 'Yarı Otomatik']],
      ['kasa', vehicle.body, ['Sedan', 'Hatchback', 'Station Wagon', 'Coupe', 'Cabrio', 'SUV', 'Crossover', 'Pickup', 'MPV']],
    ] as const) {
      const option = options.find(option => searchSlug(option) && searchSlug(option) === searchSlug(value))
        ?? options.find(option => option.toLocaleLowerCase('tr-TR') === value.trim().toLocaleLowerCase('tr-TR'))
      if (option) params.set(key, option)
    }
    return `https://www.kimbulur.com/vasita/otomobil/${brandSlug}/${modelSlug}?${params}`
  }
  const arabamVariant = brandSlug === 'toyota' && modelSlug === 'corolla' &&
    searchSlug(vehicle.trim) === 'dream' && /\b1[.,]8\b/u.test(vehicle.engine) && ['hibrit', 'hybrid'].includes(searchSlug(vehicle.fuel))
    ? '-1-8-hybrid-dream' : peugeot208ActiveEtg5 ? '-1-2-puretech-active-benzin' : ''
  function operatorSearch(provider: 'arabam' | 'sahibinden', band: number) {
    const arabam = provider === 'arabam'
    const params = new URLSearchParams()
    if (/^\d{4}$/u.test(vehicle.modelYear)) {
      params.set(arabam ? 'minYear' : 'a5_min', vehicle.modelYear)
      params.set(arabam ? 'maxYear' : 'a5_max', vehicle.modelYear)
    }
    if (referenceKm !== undefined) {
      params.set(arabam ? 'minkm' : 'a4_min', String(Math.max(0, referenceKm - band)))
      params.set(arabam ? 'maxkm' : 'a4_max', String(referenceKm + band))
    }
    if (arabam) return `https://www.arabam.com/ikinci-el/otomobil/${brandSlug}-${modelSlug}${arabamVariant}?${params}`
    params.set('query_text', [searchName, marketTerms].filter(Boolean).join(' '))
    return `https://www.sahibinden.com/otomobil?${params}`
  }

  return <section className="info-panel value-loss-calculator__case" aria-labelledby="value-loss-research-title">
    <header><h3 id="value-loss-research-title">Araştırma ve Otomasyon</h3><FileSearch size={17} aria-hidden="true" /></header>
    <button className="button button--secondary" type="button" disabled={busy} onClick={() => list([], 'report')}>Dosyadan eksper raporu seç</button>
    {reportSelection && <p>Rapor: {reportSelection.path.at(-1)}</p>}
    {picker && folder && <fieldset className="value-loss-calculator__fields" disabled={busy}>
      <legend>{picker === 'report' ? 'Eksper raporu' : picker === 'resolution' ? 'Doğrulama belgesi' : 'Araştırma kanıtlarının klasörü'}</legend>
      <span>{[folder.listing.rootName, ...folder.path].join(' / ')}</span>
      {folder.path.length > 0 && <button className="button button--secondary" type="button" onClick={() => list(folder.path.slice(0, -1), picker, folder.listing.locationVersion)}>Üst klasör</button>}
      {picker === 'evidence' && folder.path.length > 0 && <button className="button button--primary" type="button" onClick={() => {
        setBindingRecords(folder.listing.entries.filter(entry => entry.kind === 'file'
          && caseResearchBindingRecordName.safeParse(entry.name).success).map(entry => entry.name))
        setBindingRecord('')
        selectEvidence({ path: folder.path, version: folder.listing.locationVersion }); setEvidence(undefined); setLiveTsb({}); setSteps({}); setTsbOptions(undefined); setPicker(undefined)
      }}>Bu klasörü seç</button>}
      {folder.listing.entries.map(entry => entry.kind === 'directory'
        ? <button key={entry.name} className="button button--secondary" type="button" onClick={() => list([...folder.path, entry.name], picker, folder.listing.locationVersion)}><Folder size={14} />{entry.name}</button>
        : picker !== 'evidence' && /\.pdf$/iu.test(entry.name)
          ? <button key={entry.name} className="button button--secondary" type="button" onClick={() => {
            const selection = { path: [...folder.path, entry.name], version: folder.listing.locationVersion }
            if (picker === 'resolution') {
              setSource(selection)
              setResolution(previous => ({ ...previous, confirmed: false }))
              setPicker(undefined)
            } else inspect(selection, false)
          }}>{entry.name}</button> : null)}
      <button className="button button--secondary" type="button" onClick={() => setPicker(undefined)}>Kapat</button>
    </fieldset>}
    {report && <div>
      <p role="status">{report.totalLossPage ? 'Raporda pert/tam hasar kaydı var · Sayfa ' + report.totalLossPage : dateConflict ? 'Rapordaki kaza tarihi dosyayla çelişiyor.' : report.target === 'technical_pilot' ? 'Teknik pilot araç seçimi kaydedildi.' : report.target === 'operator_confirmed' ? 'Talep aracı operatör beyanıyla doğrulandı.' : matched ? 'Dosya plakası rapordaki araçla eşleşti.' : 'Talep konusu araç için doğrulama gerekiyor.'}</p>
      {report.vehicles.length > 0 && <ul>{report.vehicles.map((vehicle, index) => <li key={index}>{roles[vehicle.role]} · Sayfa {vehicle.page}{vehicle.description && ' · ' + vehicle.description}{vehicle.selected && ' · Dosya aracı'}</li>)}</ul>}
      {report.pendingRegions > 0 && <p>{report.pendingRegions} görüntü bölgesi inceleme bekliyor.</p>}
      {!matched && !dateConflict && !report.totalLossPage && reportSelection && report.vehicles.length > 0 && <button className="button button--secondary" type="button" disabled={busy} onClick={() => inspect(reportSelection, true)}>
        {plate} plakalı dosya aracını doğrula
      </button>}
      {canSave && !dateConflict && !report.totalLossPage && reportSelection && report.target !== 'operator_confirmed' && report.target !== 'technical_pilot' && report.vehicles.length > 0 && <fieldset disabled={busy}>
        <legend>Başvuru belgesi yoksa talep aracını beyan et</legend>
        <label className="form-field"><span>Talep konusu araç</span><select value={operatorVehicle} onChange={event => {
          setOperatorVehicle(event.target.value)
        }}>
          <option value="">Araç seçin</option>
          {report.vehicles.map((candidate, index) => <option key={index} value={index}>
            {roles[candidate.role]} · Sayfa {candidate.page} · {candidate.description}
          </option>)}
        </select></label>
        <button className="button button--secondary" type="button" disabled={!operatorVehicle}
          onClick={() => inspect(reportSelection, false, {
            vehicleIndex: Number(operatorVehicle), reportSha256: report.sha256, confirmed: true,
          })}>Seçimi doğrula ve beyanı kaydet</button>
      </fieldset>}
      {matched && <>
        {report.powertrainConflict?.length ? <div className="value-loss-calculator__error" role={powertrainConflict ? 'alert' : undefined}>
          <p>{powertrainConflict ? 'Motor ve yakıt bilgileri çelişiyor. Ruhsat veya güvenilir araç kaydıyla doğrulayana kadar TSB ve emsal seçimi beklemede.' : 'Rapordaki özgün motor ve yakıt gözlemleri'}</p>
          <ul>{report.powertrainConflict?.map((item, index) => <li key={index}>Sayfa {item.page} · {item.text}</li>)}</ul>
        </div> : null}
        {report.powertrainResolution && <p role="status">Operatör doğrulaması · {report.powertrainResolution.engine} · {report.powertrainResolution.fuel} · {report.powertrainResolution.type} · {report.powertrainResolution.sourcePath.at(-1)}, sayfa {report.powertrainResolution.page} · {report.powertrainResolution.reason}</p>}
        {powertrainConflict && canSave && <details>
          <summary>Motor ve yakıt bilgisini belgeyle doğrula</summary>
          <fieldset disabled={busy} aria-label="Kaynaklı motor ve yakıt doğrulaması">
          <div className="value-loss-calculator__fields">
            <label className="form-field"><span>Kaynak türü</span><select value={resolution.sourceKind}
              onChange={event => setResolution(previous => ({ ...previous, sourceKind: event.target.value, confirmed: false }))}>
              <option value="registration">Ruhsat</option><option value="vehicle-record">Güvenilir araç kaydı</option>
            </select></label>
            {([['page', 'Kaynak sayfa'], ['engine', 'Doğrulanan motor'], ['fuel', 'Doğrulanan yakıt'],
              ['type', 'Doğrulanan tam araç tipi'], ['reason', 'Doğrulama gerekçesi']] as const).map(([key, label]) =>
              <label className="form-field" key={key}><span>{label}</span><input value={resolution[key]} maxLength={key === 'reason' ? 500 : 120}
                onChange={event => setResolution(previous => ({ ...previous, [key]: event.target.value, confirmed: false }))} /></label>)}
          </div>
          <div className="tracking-actions">
            <button className="button button--secondary" type="button" onClick={() => list([], 'resolution', reportSelection?.version)}>Kaynak PDF seç</button>
            {source && <span>{source.path.join(' / ')}</span>}
          </div>
          <label className="value-loss-calculator__check"><input type="checkbox" checked={resolution.confirmed} onChange={event =>
            setResolution(previous => ({ ...previous, confirmed: event.target.checked }))} /> Belgenin seçili araca ait olduğunu ve girilen değerleri doğruladım.</label>
          <button className="button button--primary" type="button" disabled={!resolutionInput.success || source?.version !== reportSelection?.version} onClick={savePowertrain}>Kaynaklı doğrulamayı kaydet</button>
          </fieldset>
        </details>}
        <dl className="value-loss-calculator__fields value-loss-research__facts">{report.fields.map(field => <div key={field.key}>
          <dt>{reportFields[field.key]}</dt><dd>{formatReportField(field.key, field.value)} <small>· Sayfa {field.page}</small></dd>
        </div>)}</dl>
        <button className="button button--secondary" type="button" disabled={busy || !report.fields.length} onClick={() => {
          setMessage(onApply(report) ? 'Doğrulanan bilgiler boş hesap alanlarına aktarıldı.' : 'Doldurulacak boş hesap alanı bulunamadı.')
        }}>Doğrulanan bilgileri hesaba al</button>
        <details>
          <summary>TSB ve rayiç araştırması</summary>
          <div className="tracking-actions">
            <button className="button button--secondary" type="button" disabled={busy} onClick={() => list([], 'evidence')}>Kanıt klasörünü seç</button>
            {evidenceSelection && <span>{evidenceSelection.path.at(-1)}</span>}
            <button className="button button--primary" type="button" disabled={busy || (!tsbReady && !discoveryReady)}
              onClick={startResearch}>Araştırmayı Başlat</button>
            {desktopTsb() && canSave && !desktopRestricted && <>
              <button className="button button--primary" type="button" disabled={busy || !evidenceSelection || !tsbQuery('currentTsb').success || liveTsb.currentTsb?.status === 'verified'}
                onClick={() => startTsb('currentTsb')}>Güncel TSB sorgula</button>
              <button className="button button--primary" type="button" disabled={busy || !evidenceSelection || !tsbQuery('historicalTsb').success || liveTsb.historicalTsb?.status === 'verified'}
                onClick={() => startTsb('historicalTsb')}>Kaza günü TSB sorgula</button>
            </>}
          </div>
          {(['currentTsb', 'historicalTsb'] as const).map(step => steps[step] &&
            <p key={step} role="status">{step === 'currentTsb' ? 'Güncel TSB' : 'Kaza günü TSB'} · <span>{steps[step]}</span></p>)}
          {tsbOptions && <fieldset disabled={busy}>
            <legend>Doğrulanan araçla eşleşen TSB tipleri</legend>
            {tsbOptions.candidates.map(candidate => <button key={candidate.id} className="button button--secondary" type="button"
              onClick={() => startTsb(tsbOptions.step, candidate.id)}>{candidate.label} · {candidate.id}</button>)}
          </fieldset>}
          {desktopRestricted && <p role="status">TSB masaüstü oturumunu kısıtladı. Resmî sayfayı normal tarayıcıda açarak kanıt ekleyebilirsiniz.</p>}
          <div className="tracking-actions">
            <a className="button button--secondary" href="https://www.tsb.org.tr/tr/kasko-deger-listesi" target="_blank" rel="noreferrer">Güncel TSB sayfasını aç</a>
            <a className="button button--secondary" href="https://www.tsb.org.tr/tr/kasko-arsiv-listesi" target="_blank" rel="noreferrer">TSB arşiv sayfasını aç</a>
            {searchName && <>
              <a className="button button--secondary" href={operatorSearch('arabam', 50_000)}
                target="_blank" rel="noreferrer">Arabam’da {searchName} ara</a>
              <a className="button button--secondary" href={kimLink(50_000)}
                target="_blank" rel="noreferrer">KimBulur’da {searchName} ara</a>
              {referenceKm !== undefined && <a className="button button--secondary" href={kimLink(100_000)}
                target="_blank" rel="noreferrer">KimBulur’da ±100.000 km ara</a>}
              <a className="button button--secondary" href={operatorSearch('sahibinden', 50_000)}
                target="_blank" rel="noreferrer">Sahibinden’de {searchName} ara</a>
              {referenceKm !== undefined && <>
                <a href={operatorSearch('arabam', 100_000)} target="_blank" rel="noreferrer">Arabam’da ±100.000 km ara</a>
                <a href={operatorSearch('sahibinden', 100_000)} target="_blank" rel="noreferrer">Sahibinden’de ±100.000 km ara</a>
              </>}
            </>}
          </div>
          {searchName && <p>Arabam ve Sahibinden’de araç tipi, yakıt, şanzıman ve kasa eşleşmesini kontrol edin.
            Donanımı ilandaki tam adıyla girin (örneğin Dream veya Dream X-Pack). İzinli ilanların bağlantısını ve PNG kanıtını ekleyin.</p>}
          <label className="form-field"><span>İlan bağlantısı</span><input type="url" maxLength={500} value={listingUrl} onChange={event => setListingUrl(event.target.value)} /></label>
          {knownListing && <a className="button button--secondary" href={knownListing.url} target="_blank" rel="noreferrer" onClick={event => {
            try { window.sessionStorage.setItem(draftKey + ':listing', knownListing.url) }
            catch { event.preventDefault(); setMessage('Bağlantı taslağı saklanamadı.') }
          }}>İlanı tarayıcıda aç</a>}
          {listingUrl.trim() && !listing && <small>İlanın HTTPS detay bağlantısını girin.</small>}
          {listing && !knownListing && <small>İzinli ilanı kendi tarayıcınızdan açıp PNG kanıtını ekleyin.</small>}
          {discoveries && <p>{discoveries.length ? `${discoveries.length} ilan adayı · Araç ve kaynak doğrulaması gerekiyor.` : 'Bu aramada ilan adayı bulunamadı.'}</p>}
          {discoveries && discoveries.length < 3 && <p>İzinli ilanları tarayıcıda açıp bağlantı, ilan bilgileri ve PNG ile araştırmayı tamamlayın.</p>}
          {discoveries?.map((item, index) => <button className="button button--secondary" type="button" key={item.url}
            disabled={busy} onClick={() => setListingUrl(item.url)}>Aday {index + 1} · {amount.format(item.amountKurus / 100)}{item.mileageKm !== undefined && ' · ' + item.mileageKm.toLocaleString('tr-TR') + ' km'}</button>)}
          <div className="value-loss-calculator__fields">
            {(Object.entries(editableFields) as [Field, string][]).map(([key, label]) =>
              <label className="form-field" key={key}><span>{label}</span><input value={vehicle[key]} maxLength={120} disabled={busy}
                placeholder={powertrainConflict && (key === 'engine' || key === 'fuel') ? 'İnceleme gerekli' : 'Bilinmiyor'}
                inputMode={['modelYear', 'mileageKm'].includes(key) ? 'numeric' : 'text'} onChange={event => update(key, event.target.value)} /></label>)}
          </div>
          {port.saveBinding && canSave && report.target !== 'technical_pilot' && evidenceSelection && <details>
            <summary>Hasar tablosu araç bağını belgeyle doğrula</summary>
            <p>Raporun kaynak satırını ve bağlı tablo sayfalarını belirtin. Satır tutarları ayrıca incelemede kalır.</p>
            <div className="value-loss-calculator__fields">
              {([['page', 'Kaynak sayfa'], ['firstTablePage', 'İlk tablo sayfası'], ['lastTablePage', 'Son tablo sayfası'], ['excerpt', 'Rapordaki kaynak ifade']] as const)
                .map(([key, label]) => <label className="form-field" key={key}><span>{label}</span><input value={binding[key]} maxLength={key === 'excerpt' ? 120 : 2}
                  inputMode={key === 'excerpt' ? 'text' : 'numeric'} onChange={event =>
                    setBinding(previous => ({ ...previous, [key]: event.target.value, confirmed: false }))} /></label>)}
            </div>
            <label className="value-loss-calculator__check"><input type="checkbox" checked={binding.confirmed} onChange={event =>
              setBinding(previous => ({ ...previous, confirmed: event.target.checked }))} /> Belirtilen kapsamdaki hasar satırlarının talep aracına ait olduğunu özgün rapordan doğruladım.</label>
            <button className="button button--secondary" type="button" disabled={busy || !bindingInput || !bindingInput.success} onClick={() => {
              if (!bindingInput || !bindingInput.success) return
              void run(async signal => {
                const name = await port.saveBinding!(caseId, bindingInput.data, signal)
                if (signal.aborted) return
                setBindingRecords(previous => [...new Set([...previous, name])])
                setBindingRecord(name)
                setMessage('Hasar satırlarının araç aidiyeti kaydedildi. Satır tutarları incelemede.')
              })
            }}>Araç bağını kaydet</button>
            {bindingRecords.length > 0 && <label className="form-field"><span>Hasar satırı aidiyet kaydı</span>
              <select value={bindingRecord} disabled={busy} onChange={event => setBindingRecord(event.target.value)}>
                <option value="">Kayıt seçin</option>
                {bindingRecords.map(name => <option key={name} value={name}>{name}</option>)}
              </select></label>}
          </details>}
          {listing && canSave && port.saveListing && evidenceSelection && marketVehicle.success
            && <MarketCaptureForm key={listing.url + JSON.stringify(marketVehicle.data)}
              url={listing.url} vehicle={marketVehicle.data} candidatePrice={listingCandidate?.amountKurus} candidateMileage={listingCandidate?.mileageKm} disabled={busy} onSave={(capture, clear) => {
                const save = port.saveListing
                void run(async signal => {
                  await save!(caseId, { ...evidenceSelection, capture }, signal)
                  if (!signal.aborted) {
                    clear()
                    setListingUrl('')
                    try { window.sessionStorage.removeItem(draftKey + ':listing') } catch { /* The saved evidence is already on disk. */ }
                    setEvidence(undefined)
                    setMessage('İlan kanıtı vaka klasörüne kaydedildi.')
                    await evaluateListings(signal)
                  }
                })
              }} />}
          {canSave && evidenceSelection && port.saveTsb && <>
            <button className="button button--secondary" type="button" disabled={busy || !tsbQuery('currentTsb').success}
              onClick={() => setBrowserStep('currentTsb')}>Tarayıcıdan güncel TSB kanıtı ekle</button>
            <button className="button button--secondary" type="button" disabled={busy || !tsbQuery('historicalTsb').success}
              onClick={() => setBrowserStep('historicalTsb')}>Tarayıcıdan kaza günü TSB kanıtı ekle</button>
            {browserStep && browserQuery?.success && <TsbBrowserCapture key={JSON.stringify(browserQuery.data)}
              query={browserQuery.data} busy={busy} save={(capture, done) => {
                const step = browserStep
                void run(async signal => {
                  const saved = await port.saveTsb!(caseId, { ...evidenceSelection, capture }, signal)
                  if (signal.aborted) return
                  applyTsbCode(capture.vehicle.code)
                  setLiveTsb(previous => ({ ...previous, [step]: saved }))
                  setSteps(previous => ({ ...previous, [step]: saved.amountKurus
                    ? `Tarayıcı kanıtı kaydedildi · ${amount.format(saved.amountKurus / 100)}` : 'Tarayıcı kanıtı kaydedildi.' }))
                  setEvidence(undefined)
                  done()
                  setMessage('TSB kanıtı ve özgün Excel vaka klasörüne kaydedildi.')
                })
              }} />}
          </>}
          <button className="button button--primary" type="button" disabled={busy || !evidenceInput || !evidenceInput.success} onClick={() => {
            if (!evidenceInput || !evidenceInput.success) return
            void run(async signal => {
              const response = await port.evidence(caseId, evidenceInput.data, signal)
              if (!signal.aborted) setEvidence(response)
            })
          }}>Kaynakları doğrula</button>
          <button className="button button--secondary" type="button" disabled={busy || !evidenceInput || !evidenceInput.success}
            onClick={() => void run(evaluateListings)}>Yalnız rayiç kanıtlarını doğrula</button>
          {evidence && <ul>{([
            ['Güncel TSB', evidence.currentTsb], ['Kaza günü TSB', evidence.historicalTsb], ['Güncel ilan rayici', evidence.market],
          ] as const).map(([label, value]) => <li key={label}>{label} · {value.status === 'verified' && value.amountKurus
            ? amount.format(value.amountKurus / 100)
            : value.status === 'insufficient' ? `${value.count ?? 0}/3 uygun emsal` : 'Kanıt inceleme bekliyor'}
            {value.mileageComparison === 'unknown' && ' · Kilometre karşılaştırması bilinmiyor'}
            {value.sources && value.status === 'insufficient' && value.sources.length > 0 && <ul>{value.sources.map(source => <li key={source}>{source}</li>)}</ul>}
            {value.reviewCount ? ` · ${value.reviewCount} ilan inceleme bekliyor` : null}
            {value.statistics && <dl>
              <dt>Ortalama</dt><dd>{amount.format(value.statistics.averageKurus / 100)}</dd>
              <dt>Medyan</dt><dd>{amount.format(value.amountKurus! / 100)}</dd>
              <dt>En düşük / en yüksek</dt>
              <dd>{amount.format(value.statistics.minKurus / 100)} / {amount.format(value.statistics.maxKurus / 100)}</dd>
              <dt>Fiyat farkı</dt><dd>{amount.format(value.statistics.spreadKurus / 100)} ({new Intl.NumberFormat('tr-TR', {
                style: 'percent', maximumFractionDigits: 2,
              }).format(value.statistics.spreadPercent / 100)})</dd>
              <dt>Emsal sayısı</dt><dd>{value.count}</dd>
            </dl>}
          </li>)}</ul>}
          {canSavePackage && <>
            <p>Araştırma kanıtları {completeEvidence ? 'tam' : 'kısmi'}. Nihai kabul için geçerli hasar satırı aidiyet kaydı gerekir.</p>
            <button className="button button--secondary" type="button" disabled={busy} onClick={() => savePackage(false)}>
              {completeEvidence ? 'Araştırma paketini dosyaya kaydet' : 'Kısmi araştırma paketini dosyaya kaydet'}
            </button>
            {report.target !== 'technical_pilot' && <button className="button button--secondary" type="button"
              disabled={busy || !completeEvidence || !bindingRecord} onClick={() => savePackage(true)}>Nihai vaka kabulünü kaydet</button>}
          </>}
        </details>
      </>}
    </div>}
    {busy && <div><p role="status"><LoaderCircle size={15} aria-hidden="true" /> Araştırma sürüyor…</p>
      <button className="button button--secondary" type="button" onClick={() => {
        current.current?.abort()
        setMessage('İşlem iptal edildi. Kaydedilmiş sonuçlar korundu.')
        setSteps(previous => Object.fromEntries(Object.entries(previous).map(([key, value]) =>
          [key, value?.endsWith('…') ? 'İptal edildi.' : value])))
      }}>İptal et</button>
    </div>}
    {message && <p role="status">{message}</p>}
  </section>
}
