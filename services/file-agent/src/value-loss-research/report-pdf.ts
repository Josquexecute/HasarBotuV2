import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { getDocument, OPS, Util } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { parseReportEvidence, type Box, type ReportEvidence, type VerifiedClaimIdentity } from './report.js'
import { reconcilePrintedSummary, reconcileReportCosts, type CostReview, type PrintedSummaryRegion } from './report-costs.js'

type Pdf = Awaited<ReturnType<typeof getDocument>['promise']>
type Page = Awaited<ReturnType<Pdf['getPage']>>
type Matrix = number[]
const maxPages = 40
const maxRegions = 12
const scale = 240 / 72

function viewportBox(transform: Matrix, x: number, y: number, width: number, height: number): Box {
  const points = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]]
    .map(point => { Util.applyTransform(point, transform); return point })
  return [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)),
    Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))]
}

function merge(left: Box, right: Box): Box {
  return [Math.min(left[0], right[0]), Math.min(left[1], right[1]),
    Math.max(left[2], right[2]), Math.max(left[3], right[3])]
}

async function nativeLines(page: Page, view: ReturnType<Page['getViewport']>, cells?: ReportEvidence[]): Promise<ReportEvidence[]> {
  const content = await page.getTextContent()
  if (content.items.length > 10_000) throw new Error('report_text_limit')
  const lines: ReportEvidence[] = []
  let previousEndsLine = false
  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue
    const transform = Util.transform(view.transform, item.transform)
    const length = Math.hypot(transform[0]!, transform[1]!) || 1
    const verticalLength = Math.hypot(transform[2]!, transform[3]!) || 1
    const basis = [transform[0]! / length, transform[1]! / length,
      transform[2]! / verticalLength, transform[3]! / verticalLength, transform[4]!, transform[5]!]
    const box = viewportBox(basis, 0, -item.height * 0.2, item.width, item.height)
    cells?.push({ page: page.pageNumber, box, text: item.str.trim(), method: 'pdf-text' })
    const previous = lines.at(-1)
    if (!previousEndsLine && previous && Math.abs(previous.box[3] - box[3]) < 2
      && box[0] >= previous.box[2] - 2 && box[0] - previous.box[2] <= 12) {
      previous.text += ' ' + item.str.trim()
      previous.box = merge(previous.box, box)
    } else {
      lines.push({ page: page.pageNumber, box, text: item.str.trim(), method: 'pdf-text' })
    }
    previousEndsLine = item.hasEOL
  }
  return lines
}

async function imageRegions(page: Page, view: ReturnType<Page['getViewport']>): Promise<Box[]> {
  const list = await page.getOperatorList()
  if (list.fnArray.length > 150_000) throw new Error('report_operator_limit')
  const regions: Box[] = []
  const stack: Matrix[] = []
  let matrix = [1, 0, 0, 1, 0, 0]
  const add = (position: Matrix) => {
    const [l, t, r, b] = viewportBox(Util.transform(view.transform, position), 0, 0, 1, 1)
    const box = [Math.max(0, l), Math.max(0, t), Math.min(view.width, r), Math.min(view.height, b)] as const
    if (box[2] - box[0] >= 72 && box[3] - box[1] >= 24
      && (box[2] - box[0]) * (box[3] - box[1]) >= view.width * view.height * 0.025) {
      regions.push(box)
      if (regions.length > maxRegions) throw new Error('report_region_limit')
    }
  }
  for (const [index, op] of list.fnArray.entries()) {
    const args = list.argsArray[index]
    if (op === OPS.save || op === OPS.paintFormXObjectBegin) stack.push(matrix)
    if (op === OPS.restore || op === OPS.paintFormXObjectEnd) matrix = stack.pop() ?? matrix
    if (op === OPS.transform) matrix = Util.transform(matrix, args as number[])
    if (op === OPS.paintFormXObjectBegin && args?.[0]) matrix = Util.transform(matrix, args[0])
    if (op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject) add(matrix)
    if (op === OPS.paintInlineImageXObjectGroup && Array.isArray(args?.[1])) {
      for (const entry of args[1]) add(Util.transform(matrix, entry.transform))
    }
  }
  return regions
}

async function recognize(page: Page, region: Box, worker: Awaited<ReturnType<typeof import('tesseract.js')['createWorker']>>) {
  const [left, top, right, bottom] = region
  const width = Math.ceil((right - left) * scale)
  const height = Math.ceil((bottom - top) * scale)
  if (width * height > 8_000_000) throw new Error('report_ocr_pixel_limit')
  const canvas = createCanvas(width, height)
  try {
    const view = page.getViewport({ scale, offsetX: -left * scale, offsetY: -top * scale })
    await page.render({ canvas: null, canvasContext: canvas.getContext('2d'), viewport: view,
      background: '#ffffff' } as unknown as Parameters<Page['render']>[0]).promise
    const { data } = await worker.recognize(canvas.toBuffer('image/png'), { rotateAuto: false }, { text: true, blocks: true })
    return (data.blocks ?? []).flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines.map(line => ({
      page: page.pageNumber, text: line.text.trim(), method: 'regional-ocr' as const, confidence: line.confidence,
      box: [left + line.bbox.x0 / scale, top + line.bbox.y0 / scale,
        left + line.bbox.x1 / scale, top + line.bbox.y1 / scale] as const,
    }))))
  } finally {
    canvas.width = 1
    canvas.height = 1
  }
}

export async function extractExpertReport(bytes: Uint8Array, options: {
  claim?: VerifiedClaimIdentity
  languageAssetDirectory?: string
  costReview?: CostReview
  summaryRegions?: readonly PrintedSummaryRegion[]
} = {}) {
  if (bytes.byteLength === 0 || bytes.byteLength > 24 * 1024 * 1024) throw new Error('report_size_limit')
  if (options.languageAssetDirectory && (!isAbsolute(options.languageAssetDirectory)
    || /^[\\/]{2}/u.test(options.languageAssetDirectory))) throw new Error('report_local_ocr_assets_required')
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if ((options.summaryRegions?.length ?? 0) > maxPages) throw new Error('report_summary_region_limit')
  const text: ReportEvidence[] = []
  const cells: ReportEvidence[] = []
  const pdfTask = getDocument({ data: Uint8Array.from(bytes), useSystemFonts: false,
    maxImageSize: 8_000_000, verbosity: 0 })
  let worker: Awaited<ReturnType<typeof import('tesseract.js')['createWorker']>> | undefined
  const regions: { page: number; box: Box; status: 'pending' | 'review' | 'unreadable' | 'failed'; overlappingText: boolean }[] = []
  try {
    const pdf = await pdfTask.promise
    if (pdf.numPages > maxPages) throw new Error('report_page_limit')
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number)
      try {
        const view = page.getViewport({ scale: 1 })
        const lines = await nativeLines(page, view, options.costReview || options.summaryRegions?.length ? cells : undefined)
        text.push(...lines)
        const boxes: Box[] = lines.length === 0 ? [[0, 0, view.width, view.height]] : await imageRegions(page, view)
        for (const box of boxes) {
          const overlappingText = lines.some(line => line.box[2] > box[0] && line.box[0] < box[2]
            && line.box[3] > box[1] && line.box[1] < box[3])
          const region: typeof regions[number] = { page: number, box, status: 'pending', overlappingText }
          regions.push(region)
          if (!options.languageAssetDirectory || regions.length > maxRegions) continue
          try {
            if (!worker) {
              const { createWorker, OEM } = await import('tesseract.js')
              worker = await createWorker('tur', OEM.LSTM_ONLY, {
                langPath: options.languageAssetDirectory, cacheMethod: 'none', gzip: true,
                errorHandler: () => undefined,
              })
            }
            const recognized = await recognize(page, box, worker)
            text.push(...recognized)
            region.status = recognized.length ? 'review' : 'unreadable'
          } catch {
            region.status = 'failed'
          }
        }
      } finally {
        page.cleanup()
      }
    }
    const parsed = parseReportEvidence(text, options.claim)
    const identityEvidence = parsed.vehicles.flatMap(vehicle => [
      vehicle.heading, ...(vehicle.fields.plate ?? []).map(item => item.source),
      ...(vehicle.fields.vin ?? []).map(item => item.source),
    ])
    const identityObscured = regions.some(region => identityEvidence.some(item => region.page === item.page
      && region.box[0] < item.box[2] && region.box[2] > item.box[0]
      && region.box[1] < item.box[3] && region.box[3] > item.box[1]))
    const target = parsed.target.status === 'matched' && identityObscured
      ? { status: 'review' as const, reason: 'identity_raster_overlap' as const } : parsed.target
    const costReconciliation = reconcileReportCosts({
      sha256, targetIndex: target.status === 'matched' ? target.vehicleIndex : undefined,
      vehicles: parsed.vehicles.map((vehicle, index) => ({
        index, plates: (vehicle.fields.plate ?? []).filter(item => item.valid).map(item => item.value),
      })),
      cells, raster: regions, review: options.costReview,
    })
    const printedSummaries = (options.summaryRegions ?? []).map(region => reconcilePrintedSummary(cells, region, regions))
    return {
      status: 'review' as const, sha256, version: 'expert-report/2',
      coordinates: 'physical-page-top-left-points' as const, pageCount: pdf.numPages, text, regions,
      ...parsed, target, costReconciliation, printedSummaries,
    }
  } finally {
    try { await worker?.terminate() } finally { await pdfTask.destroy() }
  }
}
