import { labelKey } from './normalize.js'
import type { Box, ReportEvidence } from './report.js'

type Kind = 'part' | 'replacement' | 'repair' | 'paint' | 'labor'
const columns = ['description', 'operation', 'quantity', 'unit', 'gross', 'discount', 'net', 'vat', 'total'] as const
type Column = typeof columns[number]
const headers: Record<Column, readonly string[]> = {
  description: ['parca adi', 'kalem', 'aciklama', 'iscilik'],
  operation: ['islem', 'islem turu'], quantity: ['adet', 'miktar'], unit: ['birim fiyat', 'birim fiyati'],
  gross: ['brut tutar', 'iskonto oncesi tutar'], discount: ['iskonto', 'iskonto tutari'],
  net: ['net tutar', 'kdv haric'], vat: ['kdv', 'kdv tutari'], total: ['kdv dahil', 'genel toplam'],
}
const operations = new Map<string, Kind>([
  ['yedek parca', 'part'], ['degisim', 'replacement'], ['onarim', 'repair'], ['boya', 'paint'], ['iscilik', 'labor'],
])
export type CostRegion = { page: number; box: Box }
export type PrintedSummaryRegion = CostRegion & { kind?: 'vat' | 'parts_discount' }
export interface CostReview {
  reportSha256: string
  // The review attests to table boundaries and the monetary columns in this specific source.
  // It does not allow assigning a table to a vehicle without an explicit source anchor.
  confirmationSha256: string
  tables: readonly {
    region: CostRegion
    vehicleAnchor: CostRegion
    continuation?: { tableId: string; reference: CostRegion }
    wrappedDescriptions?: boolean
  }[]
}
type Row = {
  kind: Kind
  description: string
  quantity: number
  unit: number
  gross: number
  discount: number
  net: number
  vat: number
  total: number
  source: readonly ReportEvidence[]
}

function money(text: string): number | undefined {
  const match = /^(\d+|\d{1,3}(?:\.\d{3})+),(\d{2})(?:\s*(?:TL|₺))?$/iu.exec(text.trim())
  if (!match) return undefined
  const kuruş = Number(match[1]!.replaceAll('.', '') + match[2])
  return Number.isSafeInteger(kuruş) ? kuruş : undefined
}

function overlaps(left: CostRegion, right: CostRegion): boolean {
  return left.page === right.page && left.box[0] < right.box[2] && left.box[2] > right.box[0]
    && left.box[1] < right.box[3] && left.box[3] > right.box[1]
}

function inside(cell: ReportEvidence, region: CostRegion): boolean {
  return cell.page === region.page && cell.box[0] >= region.box[0] && cell.box[1] >= region.box[1]
    && cell.box[2] <= region.box[2] && cell.box[3] <= region.box[3]
}

function groupRows(cells: readonly ReportEvidence[]): ReportEvidence[][] {
  const rows: ReportEvidence[][] = []
  for (const cell of [...cells].sort((a, b) => a.box[3] - b.box[3])) {
    const current = rows.at(-1)
    if (current && Math.abs(current[0]!.box[3] - cell.box[3]) <= 2) current.push(cell)
    else rows.push([cell])
  }
  return rows.map(row => row.sort((a, b) => a.box[0] - b.box[0]))
}

/** Arithmetic evidence only. An accounting summary cannot establish a vehicle or damage item. */
export function reconcilePrintedSummary(cells: readonly ReportEvidence[], region: PrintedSummaryRegion, raster: readonly CostRegion[]) {
  const stop = (reason: string) => ({ status: 'review' as const, reason })
  if (!finiteRegion(region) || raster.some(box => overlaps(box, region))) return stop('summary_scope_unverified')
  const scoped = cells.filter(cell => overlaps(cell, region))
  if (scoped.some(cell => !inside(cell, region) || cell.method !== 'pdf-text')) return stop('summary_scope_unverified')
  const entries = groupRows(scoped)
  const discount = region.kind === 'parts_discount'
  const keys = discount ? ['toplam parca tutari', 'toplam iskonto tutari', 'iskontolu parca tutari']
    : ['toplam tutar', 'kdv', 'genel toplam']
  if (entries.length !== keys.length || entries.some(row => row.length !== 2)) return stop('summary_incomplete')
  const printed = keys.map(key => entries.filter(row => labelKey(row[0]!.text).replace(/:$/u, '').trim() === key))
  if (printed.some(matches => matches.length !== 1)) return stop('summary_incomplete')
  const [base, adjustment, total] = printed.map(matches => money(matches[0]![1]!.text))
  if (base === undefined || adjustment === undefined || total === undefined) return stop('summary_amount_mismatch')
  const computed = discount ? base - adjustment : base + adjustment
  if (!Number.isSafeInteger(computed) || computed !== total) return stop('summary_amount_mismatch')
  const amounts = discount ? { grossKurus: base, discountKurus: adjustment, netKurus: total }
    : { netKurus: base, vatKurus: adjustment, totalKurus: total }
  return { status: 'balanced' as const, ...amounts, source: entries, region }
}

function readTable(cells: readonly ReportEvidence[], totalMode: 'page' | 'continued' | 'final', wrappedDescriptions: boolean) {
  const grouped = groupRows(cells)
  const head = grouped.shift()
  if (head?.length !== columns.length) return { reason: 'columns_unverified' as const }
  const identified = head.map(cell => columns.find(column => headers[column].includes(labelKey(cell.text))))
  if (identified.includes(undefined) || new Set(identified).size !== columns.length) {
    return { reason: 'columns_unverified' as const }
  }
  const hasTotal = grouped.at(-1)?.some(cell => labelKey(cell.text) === 'genel toplam')
  const totalEvidence = hasTotal ? grouped.pop()! : []
  if (grouped.length === 0 || (totalMode === 'continued' ? hasTotal : !hasTotal)) {
    return { reason: 'total_missing' as const }
  }
  const mid = (cell: ReportEvidence) => (cell.box[0] + cell.box[2]) / 2
  const boundaries = head.slice(1).map((cell, index) => (head[index]!.box[2] + cell.box[0]) / 2)
  const atColumn = (cell: ReportEvidence) => {
    const column = boundaries.findIndex(boundary => mid(cell) < boundary)
    return column === -1 ? head.length - 1 : column
  }
  const incomingLabel = 'onceki sayfadan devir'
  const outgoingLabel = 'sonraki sayfaya devir'
  const hasLabel = (row: readonly ReportEvidence[], label: string) =>
    row.some(cell => labelKey(cell.text).replace(/:$/u, '') === label)
  const incoming = grouped[0] && hasLabel(grouped[0], incomingLabel) ? grouped.shift()! : undefined
  const tail = grouped.at(-1)
  const outgoing = tail && hasLabel(tail, outgoingLabel) ? grouped.pop()! : undefined
  function carryAmount(source: readonly ReportEvidence[] | undefined, label: string) {
    if (!source || source.length !== 2 || labelKey(source[0]!.text).replace(/:$/u, '') !== label
      || identified[atColumn(source[1]!)] !== 'total') return undefined
    return money(source[1]!.text)
  }
  const carryIn = carryAmount(incoming, incomingLabel)
  const carryOut = carryAmount(outgoing, outgoingLabel)
  if ((incoming && carryIn === undefined) || (outgoing && carryOut === undefined)
    || (totalMode === 'page' && (incoming || outgoing)) || (totalMode === 'final' && outgoing) || !grouped.length) {
    return { reason: 'continuation_carry_unverified' as const }
  }
  const rows: Row[] = []
  for (const source of grouped) {
    const row = new Map<Column, ReportEvidence>()
    for (const cell of source) {
      const position = atColumn(cell)
      const column = identified[position]!
      if (row.has(column) || cell.box[0] < (boundaries[position - 1] ?? -Infinity)
        || cell.box[2] > (boundaries[position] ?? Infinity)) return { reason: 'cell_alignment_conflict' as const }
      row.set(column, cell)
    }
    const previous = rows.at(-1)
    const fragment = row.size === 1 ? row.get('description') : undefined
    if (wrappedDescriptions && previous && fragment) {
      const prior = previous.source.at(-1)!
      if (fragment.box[3] > prior.box[3] && fragment.box[3] - prior.box[3] <= 16
        && !/^(?:toplam|ara toplam|genel toplam|kdv|iskonto|devam)\b/u.test(labelKey(fragment.text))) {
        previous.description += ' ' + fragment.text.trim()
        previous.source = [...previous.source, fragment]
        continue
      }
    }
    if (row.size !== columns.length) return { reason: 'row_incomplete' as const }
    const get = (column: Column) => row.get(column)!.text.trim()
    const kind = operations.get(labelKey(get('operation')))
    const count = get('quantity')
    const quantity = /^\d{1,6}$/u.test(count) ? Number(count) : 0
    const [unit, gross, discount, net, vat, total] =
      (['unit', 'gross', 'discount', 'net', 'vat', 'total'] as const).map(column => money(get(column)))
    if (!kind || !get('description') || !quantity || unit === undefined || gross === undefined
      || discount === undefined || net === undefined || vat === undefined || total === undefined) {
      return { reason: 'row_unverified' as const }
    }
    if (!Number.isSafeInteger(quantity * unit) || quantity * unit !== gross || gross - discount !== net
      || net + vat !== total) return { reason: 'row_amount_mismatch' as const }
    rows.push({ kind, description: get('description'), quantity, unit, gross, discount, net, vat, total, source })
  }
  const totals = totalEvidence.filter(cell => identified[atColumn(cell)] === 'total')
  const expected = totals.length === 1 ? money(totals[0]!.text) : undefined
  const sum = rows.reduce((acc, row) => acc + row.total, 0)
  if (!Number.isSafeInteger(sum) || (totalMode !== 'continued' && expected === undefined)
    || (totalMode === 'page' && expected !== sum)) {
    return { reason: 'table_amount_mismatch' as const }
  }
  return { rows, header: head, totalEvidence, totalKurus: sum, printedTotalKurus: expected,
    carryIn, carryOut, carryEvidence: [...(incoming ?? []), ...(outgoing ?? [])] }
}

type CostVehicle = { index: number; plates: readonly string[] }
const finiteRegion = ({ page, box }: CostRegion) => Number.isInteger(page) && page > 0 && box.every(Number.isFinite)
  && box[0] >= 0 && box[1] >= 0 && box[2] > box[0] && box[3] > box[1]

export function reconcileReportCosts(input: {
  sha256: string
  targetIndex?: number | undefined
  vehicles: readonly CostVehicle[]
  cells: readonly ReportEvidence[]
  raster: readonly CostRegion[]
  review?: CostReview | undefined
}) {
  const stop = (reason: string, tableIndex?: number) => ({ status: 'review' as const, reason, tableIndex })
  if (input.targetIndex === undefined) return stop('claim_vehicle_unverified')
  const review = input.review
  if (!review || review.reportSha256 !== input.sha256 || !/^[a-f0-9]{64}$/u.test(review.confirmationSha256)
    || !review.tables.length || review.tables.length > 40) return stop('table_scope_unverified')
  const tables = []
  const continued = new Map<string, { page: number; sum: number; carryOut: number | undefined; final: boolean }>()
  const counts = new Map<string, number>()
  for (const table of review.tables) {
    if (table.continuation) counts.set(table.continuation.tableId, (counts.get(table.continuation.tableId) ?? 0) + 1)
  }
  for (const [index, { region, vehicleAnchor, continuation, wrappedDescriptions }] of review.tables.entries()) {
    if (!finiteRegion(region) || !finiteRegion(vehicleAnchor)
      || vehicleAnchor.page !== region.page || vehicleAnchor.box[3] > region.box[1]
      || region.box[1] - vehicleAnchor.box[3] > 72
      || review.tables.slice(0, index).some(table => overlaps(table.region, region))) {
      return stop('table_scope_conflict', index)
    }
    if (input.raster.some(raster => overlaps(raster, region) || overlaps(raster, vehicleAnchor))) {
      return stop('raster_requires_review', index)
    }
    const anchors = input.cells.filter(cell => inside(cell, vehicleAnchor) && cell.method === 'pdf-text')
    const anchorRows = groupRows(anchors)
    const anchor = anchorRows.length === 1 ? anchorRows[0]!.map(cell => cell.text).join(' ') : ''
    const identified = /^hasarli arac plakasi\s*:\s*((?:0[1-9]|[1-7]\d|8[01])\s*[a-z]{1,3}\s*\d{2,5})$/u.exec(labelKey(anchor))
    const plate = identified?.[1]?.replace(/ /gu, '').toUpperCase()
    const linked = input.vehicles.filter(vehicle => plate && vehicle.plates.includes(plate))
    if (linked.length !== 1 || linked[0]!.index !== input.targetIndex) return stop('table_vehicle_unverified', index)
    const samePage = input.cells.filter(cell => cell.method === 'pdf-text' && cell.page === region.page)
    let mode: 'page' | 'continued' | 'final' = 'page'
    if (continuation) {
      const { tableId, reference } = continuation
      const previous = continued.get(tableId)
      if (!/^[a-z0-9-]{1,40}$/iu.test(tableId) || (counts.get(tableId) ?? 0) < 2
        || !finiteRegion(reference) || reference.page !== region.page
        || reference.box[3] > region.box[1] || region.box[1] - reference.box[3] > 72
        || input.raster.some(raster => overlaps(raster, reference))
        || (previous && (previous.final || previous.page + 1 !== region.page))) return stop('continuation_unverified', index)
      const referenceRows = groupRows(samePage.filter(cell => inside(cell, reference)))
      const printed = referenceRows.length === 1 ? referenceRows[0]!.map(cell => cell.text).join(' ') : ''
      if (labelKey(printed).replace(/\s*:\s*/u, ':') !== 'tablo no:' + labelKey(tableId)) {
        return stop('continuation_unverified', index)
      }
      mode = review.tables.slice(index + 1).some(table => table.continuation?.tableId === tableId) ? 'continued' : 'final'
    }
    const intervening = samePage.some(cell => cell.box[1] >= vehicleAnchor.box[3] && cell.box[3] <= region.box[1]
      && /^(?:(?:sigortali|magdur|karsi|hasarli) arac|(?:arac )?plaka)/u.test(labelKey(cell.text)))
    if (intervening || samePage.some(cell => overlaps(cell, region) && !inside(cell, region))) {
      return stop('table_scope_conflict', index)
    }
    const result = readTable(samePage.filter(cell => inside(cell, region)), mode, wrappedDescriptions === true)
    if ('reason' in result) return stop(result.reason, index)
    if (continuation) {
      const previous = continued.get(continuation.tableId)
      const sum = (previous?.sum ?? 0) + result.totalKurus
      if (previous?.carryOut !== result.carryIn || (result.carryOut !== undefined && result.carryOut !== sum)) {
        return stop('continuation_carry_mismatch', index)
      }
      if (!Number.isSafeInteger(sum) || (mode === 'final' && result.printedTotalKurus !== sum)) {
        return stop('continuation_total_mismatch', index)
      }
      continued.set(continuation.tableId, { page: region.page, sum, carryOut: result.carryOut, final: mode === 'final' })
    }
    tables.push({ ...result, region, vehicleAnchor: anchors, tableId: continuation?.tableId })
  }
  return { status: 'reconciled' as const, tables, vehicleIndex: input.targetIndex, confirmationSha256: review.confirmationSha256 }
}
