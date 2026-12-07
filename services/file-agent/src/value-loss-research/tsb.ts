import { createHash } from 'node:crypto'
import { unzipSync } from 'fflate'
import { OOXML_ZIP_LIMITS } from '../ooxml-readonly-extractor.js'
import { isIsoDay, labelKey } from './normalize.js'

export interface TsbVehicle {
  code: string
  brand: string
  type: string
  modelYear: number
}

export type TsbPeriod = { kind: 'current' } | { kind: 'historical'; day: string }
export type TsbObservation = TsbPeriod & {
  vehicle: TsbVehicle
  publishedOn?: string | undefined
  observedAt: string
  amountKurus: number
  url: string
  contentType: string
  bytes: Uint8Array
  captureSha256?: string | undefined
}

type Cell = import('xlsx').CellObject
type ReviewReason = 'missing_source' | 'period_mismatch' | 'identity_mismatch' | 'invalid_source'
  | 'schema_ambiguous' | 'model_year_missing' | 'vehicle_missing' | 'vehicle_ambiguous'
  | 'amount_missing' | 'amount_mismatch'

function review(reason: ReviewReason) {
  return { status: 'review' as const, reason }
}

const maxBytes = 16 * 1024 * 1024
const xlsMagic = 'd0cf11e0a1b11ae1'
const identityHeaders = ['markakodu', 'tipkodu', 'markaadi', 'tipadi'] as const
const mimeTypes = {
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

function workbookFormat(url: string): keyof typeof mimeTypes | undefined {
  try {
    const parsed = new URL(url)
    if (parsed.origin !== 'https://www.tsb.org.tr' || parsed.username || parsed.password
      || parsed.search || parsed.hash) return undefined
    return /^\/content\/(?:InsuranceArchives\/(?:[\w.-]|%20)+|InsuranceExcelFiles\/[\w.-]+)\.(xlsx?)$/iu
      .exec(parsed.pathname)?.[1]?.toLowerCase() as keyof typeof mimeTypes | undefined
  } catch {
    return undefined
  }
}

function boundedZip(bytes: Uint8Array): boolean {
  let count = 0
  let total = 0
  try {
    unzipSync(bytes, { filter(entry) {
      total += Math.max(entry.originalSize, entry.size)
      if (++count > OOXML_ZIP_LIMITS.entries || total > OOXML_ZIP_LIMITS.totalBytes
        || Math.max(entry.size, entry.originalSize) > OOXML_ZIP_LIMITS.entryBytes) {
        throw new Error('zip_limit')
      }
      return false
    } })
    return count > 0
  } catch {
    return false
  }
}

function value(cell: Cell | undefined): string {
  return !cell || cell.f !== undefined || cell.F !== undefined || !['s', 'n'].includes(cell.t)
    ? '' : String(cell.v ?? '').trim()
}

function sameVehicle(left: TsbVehicle, right: TsbVehicle): boolean {
  const name = (field: string) => field.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleUpperCase('tr-TR')
  return /^\d+-\d+$/u.test(left.code) && left.code === right.code
    && Number.isInteger(left.modelYear) && left.modelYear === right.modelYear
    && [left.brand, left.type].every(field => name(field).length > 0)
    && name(left.brand) === name(right.brand) && name(left.type) === name(right.type)
}

function validateCapture(vehicle: TsbVehicle, period: TsbPeriod, source: TsbSourceCapture): ReviewReason | undefined {
  const observationDay = source.observedAt.slice(0, 10)
  if (!isIsoDay(observationDay) || !source.observedAt.endsWith('Z') || !Number.isFinite(Date.parse(source.observedAt))
    || (source.publishedOn !== undefined && (!isIsoDay(source.publishedOn) || source.publishedOn > observationDay))
    || period.kind !== source.kind
    || (period.kind === 'historical' && (source.kind !== 'historical' || !isIsoDay(period.day)
      || period.day !== source.day || !source.publishedOn || source.publishedOn > period.day || period.day > observationDay))) return 'period_mismatch'
  if (!sameVehicle(vehicle, source.vehicle)) return 'identity_mismatch'
  if (!workbookFormat(source.url) || !Number.isSafeInteger(source.amountKurus) || source.amountKurus <= 0
    || (source.captureSha256 !== undefined && !/^[a-f0-9]{64}$/u.test(source.captureSha256))) return 'invalid_source'
}

export async function verifyTsbValuation(vehicle: TsbVehicle, period: TsbPeriod, source?: TsbObservation) {
  if (!source) return review('missing_source')
  const invalid = validateCapture(vehicle, period, source)
  if (invalid) return review(invalid)
  const format = workbookFormat(source.url)
  if (source.bytes.byteLength > maxBytes) return review('invalid_source')
  const bytes = Buffer.from(source.bytes)
  const mime = source.contentType.split(';')[0]?.trim().toLowerCase()
  if (!format || !bytes.length || (mime !== mimeTypes[format] && mime !== 'application/octet-stream')
    || (format === 'xls' ? bytes.subarray(0, 8).toString('hex') !== xlsMagic
      : bytes.subarray(0, 4).toString('hex') !== '504b0304' || !boundedZip(bytes))) return review('invalid_source')
  try {
    const { read, utils } = await import('xlsx')
    const workbook = read(bytes, {
      type: 'buffer', dense: true, cellFormula: true, cellHTML: false, cellText: false, cellNF: false,
    })
    const headers = workbook.SheetNames.flatMap(sheet => {
      const rows = workbook.Sheets[sheet]?.['!data'] as (Cell | undefined)[][] | undefined
      if (!rows) return []
      return rows.slice(0, 12).flatMap((row, index) => {
        if (!row) return []
        const keys = Array.from(row, cell => labelKey(value(cell)).replace(/ /gu, ''))
        if (!identityHeaders.every(header => keys.filter(key => key === header).length === 1)) return []
        return [{ sheet, rows, index, keys }]
      })
    })
    if (headers.length !== 1) return review('schema_ambiguous')
    const { sheet, rows, index, keys } = headers[0]!
    const year = String(vehicle.modelYear)
    const priceColumn = keys.indexOf(year)
    if (priceColumn < 0) return review('model_year_missing')
    if (keys.lastIndexOf(year) !== priceColumn) return review('schema_ambiguous')
    const [brandCode, typeCode, brand, type] = identityHeaders.map(key => keys.indexOf(key)) as [number, number, number, number]
    const matches: number[] = []
    for (let row = index + 1; row < rows.length; row++) {
      const cells = rows[row]
      if (cells && value(cells[brandCode]) + '-' + value(cells[typeCode]) === vehicle.code) matches.push(row)
    }
    if (matches.length !== 1) return review(matches.length ? 'vehicle_ambiguous' : 'vehicle_missing')
    const row = matches[0]!
    const cells = rows[row]!
    if (!sameVehicle(vehicle, { ...vehicle, brand: value(cells[brand]), type: value(cells[type]) })) return review('identity_mismatch')
    const price = value(cells[priceColumn])
    const amountKurus = Math.round(Number(price) * 100)
    if (!/^\d+(?:\.\d{1,2})?$/u.test(price) || !Number.isSafeInteger(amountKurus) || amountKurus <= 0) return review('amount_missing')
    if (amountKurus !== source.amountKurus) return review('amount_mismatch')
    const observation: TsbSourceCapture = {
      ...period, vehicle, publishedOn: source.publishedOn, observedAt: source.observedAt,
      amountKurus, url: source.url, captureSha256: source.captureSha256,
    }
    return {
      status: 'verified' as const, amountKurus, observation, format,
      sha256: createHash('sha256').update(bytes).digest('hex'), sheet,
      workbookReader: 'sheetjs/0.20.3', address: utils.encode_cell({ r: row, c: priceColumn }),
      yearAddress: utils.encode_cell({ r: index, c: priceColumn }),
    }
  } catch {
    return review('invalid_source')
  }
}

export type TsbSourceCapture = Omit<TsbObservation, 'bytes' | 'contentType'> & TsbPeriod

/** Downloads the published file linked by an explicit TSB observation. No retries or redirects. */
export async function researchTsbValuation(vehicle: TsbVehicle, period: TsbPeriod, capture?: TsbSourceCapture) {
  if (!capture) return review('missing_source')
  const invalid = validateCapture(vehicle, period, capture)
  if (invalid) return review(invalid)
  try {
    const response = await fetch(capture.url, { redirect: 'error', signal: AbortSignal.timeout(15_000) })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      return { status: 'review' as const, reason: 'source_http_error', httpStatus: response.status,
        retryAfter: response.headers.get('retry-after') }
    }
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of response.body.values()) {
      size += chunk.byteLength
      if (size > maxBytes) return review('invalid_source')
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks, size)
    const result = await verifyTsbValuation(vehicle, period, {
      ...capture, contentType: response.headers.get('content-type') ?? '', bytes,
    })
    return result.status === 'verified' ? { ...result, workbookBytes: bytes } : result
  } catch {
    return { status: 'review' as const, reason: 'source_unavailable' }
  }
}
