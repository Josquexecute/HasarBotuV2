import { isIsoDay, labelKey } from './normalize.js'

import { peugeot208ActiveEtg5Profile } from '@hasarbotu/contracts'

export type Box = readonly [left: number, top: number, right: number, bottom: number]
export interface ReportEvidence {
  page: number
  box: Box
  text: string
  method: 'pdf-text' | 'regional-ocr'
  confidence?: number
}

type Role = 'insured' | 'victim' | 'counterparty' | 'claimant'
const roles = new Map<string, Role>([
  ['sigortali arac', 'insured'], ['magdur arac', 'victim'], ['karsi arac', 'counterparty'],
])
const fields = new Map<string, Field>([
  ['plaka', 'plate'], ['plaka no', 'plate'], ['plaka numarasi', 'plate'], ['arac plakasi', 'plate'],
  ['sasi', 'vin'], ['sasi no', 'vin'], ['sasi numarasi', 'vin'],
  ['marka', 'brand'], ['markasi', 'brand'], ['model yili', 'modelYear'], ['tip', 'type'], ['tipi', 'type'], ['arac tip', 'type'], ['arac tipi', 'type'],
  ['donanim', 'trim'], ['paket', 'trim'], ['km', 'mileage'], ['kilometre', 'mileage'],
  ['kilometresi', 'mileage'], ['yakit tipi', 'fuel'], ['vites tipi', 'transmission'],
  ['sanziman tipi', 'transmission'], ['kasa tipi', 'body'], ['kullanim sekli', 'usage'],
  ['trafige cikis tarihi', 'registrationDate'], ['arac piyasa degeri', 'marketValue'],
  ['motor tipi', 'engine'], ['model', 'model'], ['kusur orani', 'faultCandidate'],
] as const)
type Field = 'plate' | 'vin' | 'brand' | 'modelYear' | 'type' | 'trim' | 'mileage' | 'faultCandidate' | 'model' | 'engine' | 'fuel' | 'transmission' | 'body' | 'usage' | 'registrationDate' | 'marketValue'
type Observation = { value: string; valid: boolean; source: ReportEvidence }
type Vehicle = { role: Role; heading: ReportEvidence; reference?: string; fields: Partial<Record<Field, Observation[]>> }
export interface VerifiedClaimIdentity {
  plate?: string
  vin?: string
  sourceSha256: string
}

function fieldValue(field: Field, raw: string): string | undefined {
  if (field === 'vin') return /^[A-HJ-NPR-Z0-9]{17}$/iu.test(raw) ? raw.toUpperCase() : undefined
  if (field === 'plate') {
    const compact = raw.normalize('NFKC').toUpperCase().replace(/\s+/gu, '')
      .replace(/^0?(\d{2})-?([A-Z]{1,3})-?(\d{2,5})$/u, '$1$2$3')
    return /^(?:0[1-9]|[1-7]\d|8[01])[A-Z]{1,3}\d{2,5}$/u.test(compact) ? compact : undefined
  }
  if (field === 'registrationDate') return accidentDay(raw)
  if (field === 'modelYear') return /^(?:19|20)\d{2}$/u.test(raw) ? raw : undefined
  if (field === 'faultCandidate') {
    const ratio = /^(?:%\s*(\d{1,3})|(\d{1,3})\s*%)$/u.exec(raw)
    const amount = ratio?.[1] ?? ratio?.[2]
    return amount !== undefined && Number(amount) <= 100 ? String(Number(amount)) : undefined
  }
  if (field === 'mileage') {
    return /^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:\s*km)?$/iu.test(raw)
      ? raw.replace(/[^0-9]/gu, '') : undefined
  }
  return raw || undefined
}

function accidentDay(raw: string): string | undefined {
  const parts = /^(\d{2})([./-])(\d{2})\2(\d{4})(?:\s+(?:-\s+)?(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?$/u.exec(raw)
  const day = parts ? [parts[4], parts[3], parts[1]].join('-') : raw
  return isIsoDay(day) ? day : undefined
}

function identifyTarget(vehicles: Vehicle[], references: Observation[], claim?: VerifiedClaimIdentity) {
  const identityKeys = ['plate', 'vin'] as const
  const identities = vehicles.map((vehicle, index) => {
    const possible = identityKeys.map(key => [...new Set((vehicle.fields[key] ?? []).filter(item => item.valid).map(item => item.value))])
    return { index, possible, conflicted: identityKeys.some((key, position) =>
      possible[position]!.length > 1 || vehicle.fields[key]?.some(item => !item.valid)) }
  })
  const documentRefs = [...new Set(references.map(item => labelKey(item.value)))]
  if (documentRefs.length > 1) return { status: 'conflict' as const }
  if (!claim) {
    const referencesMatched = vehicles.flatMap((vehicle, index) => vehicle.reference
      && documentRefs[0] === labelKey(vehicle.reference) ? [index] : [])
    return { status: referencesMatched.length > 1 ? 'conflict' as const : referencesMatched.length === 1
      ? 'candidate' as const : 'missing' as const, vehicleIndex: referencesMatched[0] }
  }
  const supplied = identityKeys.map(key => claim[key] ? fieldValue(key, claim[key]) : undefined)
  if (!/^[a-f0-9]{64}$/u.test(claim.sourceSha256) || !supplied.some(Boolean)
    || identityKeys.some((key, index) => claim[key] !== undefined && !supplied[index])) return { status: 'review' as const }
  const linked = identities.filter(item => supplied.some((id, index) => id && item.possible[index]!.includes(id)))
  if (linked.length !== 1) return { status: linked.length ? 'conflict' as const : 'review' as const }
  const match = linked[0]!
  if (match.conflicted || !supplied.every((id, index) => !id || match.possible[index]!.includes(id))) {
    return { status: 'conflict' as const }
  }
  const target = vehicles[match.index]!
  if (documentRefs[0] && ![target.reference, ...supplied].some(id => id && labelKey(id) === documentRefs[0])) {
    return { status: 'conflict' as const }
  }
  return { status: 'matched' as const, vehicleIndex: match.index, claimSourceSha256: claim.sourceSha256 }
}

function reportRows(lines: readonly ReportEvidence[]) {
  const trusted = lines.filter(line => line.method === 'pdf-text' || (line.confidence ?? 0) >= 92)
    .sort((a, b) => a.page - b.page || a.box[1] - b.box[1] || a.box[0] - b.box[0])
  return trusted.flatMap((line, index) => {
    if (line.text.trimStart().startsWith(':')) return []
    if (line.text.includes(':')) return [line]
    const totalLossLabel = /^(?:pert total|tam hasar)$/u.test(labelKey(line.text))
    const dateLabel = /^(?:hasar|kaza) tarihi(?: - saati)?$/u.test(labelKey(line.text))
    const values = trusted.slice(index + 1, index + 5).filter(value => value.page === line.page
      && value.method === line.method && value.box[0] > line.box[2]
      && Math.abs(value.box[1] - line.box[1]) <= 3 && (value.text.trimStart().startsWith(':') || dateLabel && accidentDay(value.text.trim())
        || totalLossLabel && /^(?:evet|hayir)$/u.test(labelKey(value.text))))
    if (values.length !== 1) return [line]
    const value = values[0]!
    if (trusted[index + 1] !== value) return [line]
    return [{ ...line, text: line.text.trimEnd() + (value.text.trimStart().startsWith(':') ? ' ' : ': ') + value.text.trimStart(),
      box: [line.box[0], Math.min(line.box[1], value.box[1]), value.box[2], Math.max(line.box[3], value.box[3])] as Box,
      ...(line.method === 'regional-ocr' ? { confidence: Math.min(line.confidence!, value.confidence!) } : {}) }]
  })
}

export function parseReportEvidence(lines: readonly ReportEvidence[], claim?: VerifiedClaimIdentity) {
  const vehicles: Vehicle[] = []
  const dates: Observation[] = []
  const totalLossEvidence: ReportEvidence[] = []
  const targetReferences: Observation[] = []
  const partCandidates: ReportEvidence[] = []
  const revisionEvidence: ReportEvidence[] = []
  let active: Vehicle | undefined
  let currentPage = 0
  let lastVehicleRow: ReportEvidence | undefined
  let previousRow: ReportEvidence | undefined
  let continuation = false
  let pendingFault: Observation | undefined
  let driverRole: Role | undefined
  for (const source of reportRows(lines)) {
    const pageMarker = source.text.trim()
    if (/^(?:about:blank|\d+\/\d+)$/iu.test(pageMarker)
      || source.box[1] < 25 && /^(?:\d{2}\.\d{2}\.\d{4}\s+\d{2}:\d{2}|[\p{L}\p{N}.-]+\s*\/.*)$/iu.test(pageMarker)) continue
    const previous = previousRow
    previousRow = source
    if (source.page !== currentPage) {
      if (!lastVehicleRow || source.page !== currentPage + 1 || lastVehicleRow.page !== currentPage
        || !previous || previous.box[1] - lastVehicleRow.box[1] > 40 || source.box[1] > 90
        || Math.abs(source.box[0] - lastVehicleRow.box[0]) > 18
        || !fields.has(labelKey(source.text.split(':')[0] ?? ''))) active = undefined
      continuation = Boolean(active)
      currentPage = source.page
      pendingFault = undefined
      driverRole = undefined
    }
    const text = source.text.trim()
    const [label, ...rest] = text.split(':')
    const raw = rest.join(':').trim()
    const key = labelKey(label ?? '')
    const driver = /^(sigortali arac|magdur arac|karsi arac) surucu(?: bilgileri)?$/u.exec(key)
    if (driver) {
      active = undefined
      pendingFault = undefined
      driverRole = roles.get(driver[1]!)
      continue
    }
    const heading = /^(sigortali arac|magdur arac|karsi arac)(?: bilgileri)?$/u.exec(key)
    let role = heading ? roles.get(heading[1]!) : undefined
    if (!role && source.method === 'pdf-text') {
      const registration = /^(sigortali arac|magdur arac|karsi arac) tescil belgesi bilgileri$/u.exec(key)
      if (registration) role = roles.get(registration[1]!)
      if (/^tazminat talep (?:eden|edilen) arac bilgileri$/u.test(key)) role = 'claimant'
    }
    if (role) {
      continuation = false
      active = { role, heading: source, fields: {}, ...(raw ? { reference: raw } : {}) }
      if (pendingFault && driverRole === role && pendingFault.source.page === source.page
        && source.box[1] - pendingFault.source.box[1] <= 100) active.fields.faultCandidate = [pendingFault]
      pendingFault = undefined
      lastVehicleRow = source
      vehicles.push(active)
      continue
    }
    if (/^(?:\[x\]\s*(?:on|kesin|ek) rapor|revize rapor|onceki belge|etkilenen satir)/u.test(key)
      || /\[x\]\s*(?:on|kesin|ek) rapor/u.test(labelKey(text))) revisionEvidence.push(source)
    if (key === 'basvuru hedefi' && raw) targetReferences.push({ value: raw, valid: true, source })
    if (rest.length && /^(?:ek beyan )?(?:hasar|kaza) tarihi(?: - saati)?$/u.test(key)) {
      const day = accidentDay(raw)
      dates.push({ value: day ?? raw, valid: day !== undefined, source })
    }
    if (/^(?:pert total|tam hasar) evet$/u.test(labelKey(text).replace(/\s*:\s*/gu, ' '))) {
      totalLossEvidence.push(source)
    }
    if (key === 'parca' || /^parca\s+islem\b/u.test(key)) partCandidates.push(source)
    const field = fields.get(key)
    if (driverRole && !active && field === 'faultCandidate' && rest.length) {
      const value = fieldValue(field, raw)
      if (value !== undefined) pendingFault = { value, valid: true, source }
    }
    if (continuation && active && (field === 'plate' || field === 'vin')) {
      const identity = fieldValue(field, raw)
      const prior = active.fields[field] ?? []
      if (prior.length && (!identity || prior.some(item => !item.valid || item.value !== identity))) active = undefined
    }
    if (active && rest.length && Math.abs(source.box[0] - active.heading.box[0]) <= 36) {
      const add = (name: Field, value: string) => {
        const normalized = fieldValue(name, value)
        ;(active!.fields[name] ??= []).push({ value: normalized ?? value, valid: normalized !== undefined, source })
        lastVehicleRow = source
      }
      let variant = field === 'type' ? raw : undefined
      const year = (key === 'model' || key === 'modeli ve cinsi')
        ? /^((?:19|20)\d{2})(?:$|\s*[-/])/u.exec(raw)?.[1] : undefined
      if (field && !(year && active.fields.type?.some(item => peugeot208ActiveEtg5Profile(item.value)))) add(field, raw)
      if (key === 'arac sigorta degeri') lastVehicleRow = source
      if (key === 'markasi ve tipi' || key === 'marka ve tip') {
        const split = /^([^/]+)\s*\/\s*(.+)$/u.exec(raw)
          ?? /^([^-]+)-\s*([^-\s]+(?:\s+.+)?)$/u.exec(raw)
        if (split) {
          add('brand', split[1]!.trim())
          variant = split[2]!
          add('type', variant)
          const engine = /^(.+?)\s+(\d[.,]\d\s+(?:TSI|TDI|TCE|DCI|HDI|CDI|CDTI|GDI|MPI|D-4D)(?:\s*\(\d+\))?)(?:\s+(.+))?$/iu.exec(split[2]!)
          if (engine) {
            add('model', engine[1]!)
            add('engine', engine[2]!)
            const trim = engine[3]?.replace(/\s+(?:TIPTRON\w*|DSG|EDC|CVT)$/iu, '')
            if (trim) add('trim', trim)
          }
        }
      }
      const peugeot = peugeot208ActiveEtg5Profile(variant)
      if (peugeot) for (const name of ['model', 'trim', 'engine', 'fuel', 'transmission', 'body'] as const) add(name, peugeot[name])
      if (year) add('modelYear', year)
    }
    if (key === 'basvuru hedefi' || key === 'ekspertiz raporu' || key === 'surucu bilgileri' || key === 'hasar bilgileri'
      || /^(?:parca|iscilik|police|olay|hasar tarihi|kaza tarihi|hasar aciklamasi|arac disi hasarli)\b/u.test(key)) {
      active = undefined
    }
  }
  const distinctDates = [...new Set(dates.filter(item => item.valid).map(item => item.value))]
  const dateStatus = distinctDates.length > 1 ? 'conflict' : distinctDates.length === 1 && dates.every(item => item.valid)
    ? 'candidate' : 'review'
  return {
    vehicles: vehicles.map(vehicle => {
      const engine = vehicle.fields.engine ?? []
      const fuel = vehicle.fields.fuel ?? []
      const distinct = (observations: Observation[]) => new Set(observations.filter(item => item.valid).map(item => labelKey(item.value))).size
      const powertrainConflict = distinct(engine) > 1 || distinct(fuel) > 1
        || engine.some(item => /\bTSI\b/iu.test(item.value))
        && fuel.some(item => /^dizel$/u.test(labelKey(item.value)))
        || engine.some(item => /\b(?:TDI|DCI|HDI|CDTI)\b/iu.test(item.value))
        && fuel.some(item => /^(?:benzin|benzinli)$/u.test(labelKey(item.value)))
      return { ...vehicle, powertrainConflict }
    }), target: identifyTarget(vehicles, targetReferences, claim), targetReferences,
    accidentDate: { status: dateStatus, value: dateStatus === 'candidate' ? distinctDates[0] : undefined, observations: dates },
    partCandidates, revisionEvidence, totalLossEvidence,
  }
}
