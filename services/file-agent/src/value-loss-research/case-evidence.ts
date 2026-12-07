import { createHash } from 'node:crypto'
import type { CaseFileAgentCommand, CaseResearchEvidenceResult } from '@hasarbotu/contracts'
import { runValueLossResearch } from './index.js'
import { checkResearchPng, decodeMarketCapture } from './market-store.js'
import { evaluateMarket, instant, type MarketObservation } from './market.js'
import type { TsbPeriod, TsbSourceCapture } from './tsb.js'

type Research = Extract<CaseFileAgentCommand, { action: 'research-evidence' }>
type Input = Omit<Research, 'location' | 'action'>
type FileAccess = {
  read(path: readonly string[], sizeLimit: number): Promise<Buffer>
  list(path: readonly string[]): Promise<readonly string[]>
}
const mb = 1024 * 1024
const workbookLimit = 16 * mb
const imageLimit = 5 * mb
const manifestLimit = 16 * 1024
const base64Length = (bytes: number) => Math.ceil(bytes / 3) * 4
const captureLimit = manifestLimit + base64Length(workbookLimit) + base64Length(imageLimit)
const review = { status: 'review' as const }
const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const decodeAsset = (encoded: unknown, limit: number) => typeof encoded === 'string' && encoded.length <= base64Length(limit)
  ? Buffer.from(encoded, 'base64') : undefined

export async function readCaseResearchEvidence(input: Input, files: FileAccess, now = new Date(), packageSources = false) {
  const assets: Record<string, Uint8Array> = {}
  let comparables: { url: string; priceKurus: number; mileageKm: number }[] = []
  const evidenceUrls = new Set<string>()
  const names = files.list(input.path).catch(() => [])
  type Manifest = { observation?: TsbSourceCapture; format?: string; sha256?: string; workbookBase64?: unknown; pngBase64?: unknown }
  async function tsb(period: TsbPeriod) {
    if (!input.code || !input.type) return review
    const vehicle = { code: input.code, brand: input.vehicle.brand, type: input.type, modelYear: input.vehicle.modelYear }
    let root = [...input.path, period.kind === 'current' ? 'current' : period.day]
    let basename = 'workbook'
    let imageName = 'tsb.png'
    let manifest: Manifest | undefined
    let singleFile = false
    const prefix = 'TSB-' + (period.kind === 'current' ? 'Guncel' : period.day) + '-'
    for (const name of (await names).filter(name => name.startsWith(prefix) && /^TSB-(?:Guncel|\d{4}-\d\d-\d\d)-\d{17}-[a-f0-9]{16}(?:\.single)?\.json$/u.test(name)).sort().reverse().slice(0, 12)) {
      const inOneFile = name.endsWith('.single.json')
      const candidate = JSON.parse((await files.read([...input.path, name], inOneFile ? captureLimit : manifestLimit)).toString('utf8')) as Manifest
      if (candidate?.observation?.vehicle?.code !== vehicle.code || candidate.observation.vehicle.modelYear !== vehicle.modelYear) continue
      manifest = candidate
      singleFile = inOneFile
      root = [...input.path]
      basename = name.slice(0, -5)
      imageName = basename + '.png'
      break
    }
    manifest ??= JSON.parse((await files.read([...root, 'manifest.json'], manifestLimit)).toString('utf8')) as Manifest
    const observation = manifest?.observation
    if (!observation || (manifest.format !== 'xls' && manifest.format !== 'xlsx')) return review
    const time = instant(observation.observedAt)
    if (!Number.isFinite(time) || time > now.valueOf()
      || (period.kind === 'current' && now.valueOf() - time > 3 * 86_400_000)) return review
    const [bytes, image] = singleFile
      ? [decodeAsset(manifest.workbookBase64, workbookLimit), decodeAsset(manifest.pngBase64, imageLimit)]
      : await Promise.all([files.read([...root, basename + '.' + manifest.format], workbookLimit), files.read([...root, imageName], imageLimit)])
    if (!bytes || !image || bytes.length > workbookLimit || image.length > imageLimit) return review
    if (hash(bytes) !== manifest.sha256 || hash(image) !== observation.captureSha256) return review
    await checkResearchPng(image)
    const result = await runValueLossResearch({ kind: 'tsb', vehicle, period, source: {
      ...observation, contentType: 'application/octet-stream', bytes,
    } })
    if (result.status !== 'verified') return review
    if (packageSources) {
      const name = period.kind === 'current' ? 'tsb-guncel' : 'tsb-kaza-gunu'
      assets[name + '/workbook.' + result.format] = bytes
      assets[name + '/ekran.png'] = image
      assets[name + '/kaynak.json'] = Buffer.from(JSON.stringify(result, null, 2))
    }
    return { status: 'verified' as const, amountKurus: result.amountKurus, source: observation.url }
  }

  async function market() {
    const root = [...input.path, 'rayic']
    const nested = await files.list(root).catch(() => [] as readonly string[])
    const captures = [...(await names).map(name => [...input.path, name]), ...nested.map(name => [...root, name])]
      .filter(path => /^capture-[a-f0-9]{64}\.json$/u.test(path.at(-1)!))
    if (captures.length > 40) return review
    const observations: MarketObservation[] = []
    const sourcePaths = new Map<MarketObservation, string[]>()
    for (const path of captures) {
      const source = decodeMarketCapture(path.at(-1)!, (await files.read(path, 7 * mb)).toString('utf8'))
      if (!source) return review
      if (source.screenshotPng && hash(Buffer.from(source.screenshotPng, 'base64')) === source.capture.evidenceSha256) {
        evidenceUrls.add(source.capture.url)
      }
      observations.push(source.capture)
      sourcePaths.set(source.capture, path)
    }
    const result = evaluateMarket({ kind: 'current', vehicle: input.vehicle, asOf: now.toISOString() }, observations)
    if (result.status === 'review') return review
    const reviewCount = result.assessments.filter(item => item.reason === 'review_required'
      || item.reason === 'price_unverified').length
    const details = { ...(result.mileageComparison === 'unknown' ? { mileageComparison: result.mileageComparison } : {}),
      ...(reviewCount > 0 ? { reviewCount } : {}) }
    const verifiedAssets: typeof assets = {}
    for (const [index, item] of result.selected.entries()) {
      const path = sourcePaths.get(item)!
      const source = decodeMarketCapture(path.at(-1)!, (await files.read(path, 7 * mb)).toString('utf8'))
      if (!source?.screenshotPng) return review
      const image = Buffer.from(source.screenshotPng, 'base64')
      if (hash(image) !== item.evidenceSha256) return review
      await checkResearchPng(image)
      if (packageSources) {
        verifiedAssets['rayic-' + (index + 1) + '/ekran.png'] = image
        verifiedAssets['rayic-' + (index + 1) + '/kaynak.json'] = Buffer.from(JSON.stringify(item, null, 2))
      }
    }
    Object.assign(assets, verifiedAssets)
    const sources = result.selected.map(item => item.url)
    comparables = result.selected.map(item => ({ url: item.url, priceKurus: item.priceKurus, mileageKm: item.vehicle.mileageKm }))
    if (result.status === 'insufficient') return { status: 'insufficient' as const, count: result.eligibleCount, ...(sources.length ? { sources } : {}), ...details }
    return { status: 'verified' as const, count: 3, amountKurus: result.medianKurus,
      sources, statistics: result.statistics, ...details }
  }

  // Keep the two high-memory workbook jobs sequential while listing checks run independently.
  const workbooks = async () => {
    if (input.scope === 'market' && !packageSources) return { currentTsb: review, historicalTsb: review }
    const currentTsb = await tsb({ kind: 'current' }).catch(() => review)
    const historicalTsb = input.accidentDay ? await tsb({ kind: 'historical', day: input.accidentDay }).catch(() => review) : review
    return { currentTsb, historicalTsb }
  }
  const [results, listings] = await Promise.all([workbooks(), market().catch(() => review)])
  const summary: CaseResearchEvidenceResult = { ...results, market: listings }
  return { summary, assets, comparables, evidenceUrls: [...evidenceUrls] }
}
