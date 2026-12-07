import { parseManualListingUrl } from '@hasarbotu/contracts'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, open, readFile, readdir, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { evaluateMarket, instant, isMarketVehicle, isSha256, parseListingUrl, type MarketObservation, type MarketQuery } from './market.js'
import { isIsoDay } from './normalize.js'

const maxImageBytes = 5 * 1024 * 1024
const maxEnvelopeBytes = Math.ceil(maxImageBytes * 4 / 3) + 8192
type ManualCapture = Omit<MarketObservation, 'evidenceSha256' | 'mode'>
type Envelope = { capture: MarketObservation; screenshotPng: string | null }
const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')

export function decodeMarketCapture(name: string, payload: string): Envelope | undefined {
  if (name !== 'capture-' + sha256(payload) + '.json') return
  let envelope: Envelope
  try { envelope = JSON.parse(payload) as Envelope } catch { return }
  if (!envelope?.capture || (envelope.capture.status === 'active' && !envelope.screenshotPng)
    || (envelope.screenshotPng !== null && typeof envelope.screenshotPng !== 'string')
    || (envelope.screenshotPng && sha256(Buffer.from(envelope.screenshotPng, 'base64')) !== envelope.capture.evidenceSha256)) return
  return envelope
}

async function publish(directory: string, prefix: string, payload: string) {
  await mkdir(directory, { recursive: true })
  const id = sha256(payload)
  const target = join(directory, prefix + id + '.json')
  const pending = join(directory, '.pending-' + randomUUID())
  const file = await open(pending, 'wx', 0o600)
  try {
    try {
      await file.writeFile(payload, 'utf8')
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(pending, target).catch(async error => {
      // On a concurrent retry, the already published identical file is sufficient.
      if (await readFile(target, 'utf8').catch(() => null) !== payload) throw error
    })
  } finally {
    await unlink(pending).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
  return id
}

export async function addMarketLink(directory: string, url: string) {
  const link = parseListingUrl(url)
  if (!link) throw new Error('market_listing_url_invalid')
  await publish(directory, 'link-', JSON.stringify(link))
  return link
}

export async function checkResearchPng(bytes: Uint8Array) {
  const buffer = Buffer.from(bytes)
  if (bytes.byteLength < 33 || bytes.byteLength > maxImageBytes
    || buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
    || buffer.toString('ascii', 12, 16) !== 'IHDR') throw new Error('market_screenshot_invalid')
  const width = buffer.readUInt32BE(16)
  const height = buffer.readUInt32BE(20)
  if (width < 320 || height < 160 || width * height > 12_000_000) throw new Error('market_screenshot_invalid')
  const { loadImage } = await import('@napi-rs/canvas')
  const image = await loadImage(buffer)
  if (width !== image.width || height !== image.height) throw new Error('market_screenshot_invalid')
}

export async function buildMarketCapture(input: ManualCapture, bytes?: Uint8Array) {
  const link = parseManualListingUrl(input.url)
  if (!link || !Number.isFinite(instant(input.observedAt)) || instant(input.observedAt) > Date.now()
    || input.operatorConfirmed !== true || !['active', 'removed', 'restricted', 'unavailable'].includes(input.status)) {
    throw new Error('market_capture_unverified')
  }
  if (input.status === 'active') {
    if (!bytes || !isMarketVehicle(input.vehicle, Number(input.observedAt.slice(0, 4)))
      || !isIsoDay(input.listingDate) || input.listingDate > input.observedAt.slice(0, 10)
      || !isSha256(input.sellerKey) || !isSha256(input.visualKey)
      || !Number.isSafeInteger(input.priceKurus) || input.priceKurus <= 0) throw new Error('market_capture_unverified')
  }
  if (bytes) await checkResearchPng(bytes)
  const v = input.vehicle
  const capture: MarketObservation = {
    url: link.url, mode: 'operator', operatorConfirmed: true, observedAt: input.observedAt,
    status: input.status, listingDate: input.status === 'active' ? input.listingDate : '',
    priceKurus: input.status === 'active' ? input.priceKurus : 0,
    vehicle: input.status === 'active' ? { brand: v.brand, model: v.model, modelYear: v.modelYear, trim: v.trim,
      engine: v.engine, fuel: v.fuel, transmission: v.transmission, body: v.body,
      mileageKm: v.mileageKm, damageHistory: v.damageHistory } : {
      brand: '', model: '', modelYear: 0, trim: '', engine: '', fuel: '',
      transmission: '', body: '', mileageKm: 0, damageHistory: '',
    },
    sellerKey: input.status === 'active' ? input.sellerKey : '', visualKey: input.status === 'active' ? input.visualKey : '',
    ...(input.priceKind === undefined ? {} : { priceKind: input.priceKind }),
    ...(input.reviewNote ? { reviewNote: input.reviewNote.trim() } : {}),
    evidenceSha256: bytes ? sha256(bytes) : '',
  }
  const envelope: Envelope = { capture, screenshotPng: bytes ? Buffer.from(bytes).toString('base64') : null }
  return { capture, payload: JSON.stringify(envelope) }
}

export async function saveMarketCapture(directory: string, input: ManualCapture, bytes?: Uint8Array) {
  const { capture, payload } = await buildMarketCapture(input, bytes)
  const id = await publish(directory, 'capture-', payload)
  return { id, capture }
}

export async function evaluateSavedMarket(directory: string, query: MarketQuery) {
  const names = await readdir(directory).catch(error => {
    if (error.code === 'ENOENT') return [] as string[]
    throw error
  })
  const captures = names.filter(name => /^capture-[a-f0-9]{64}\.json$/u.test(name))
  if (captures.length > 200) return { status: 'review' as const, reason: 'market_store_limit' }
  const observations: MarketObservation[] = []
  for (const name of captures.sort()) {
    const path = join(directory, name)
    const stat = await lstat(path)
    if (!stat.isFile() || stat.size > maxEnvelopeBytes) return { status: 'review' as const, reason: 'market_store_integrity' }
    const payload = await readFile(path, 'utf8')
    const envelope = decodeMarketCapture(name, payload)
    if (!envelope) return { status: 'review' as const, reason: 'market_store_integrity' }
    observations.push(envelope.capture)
  }
  return evaluateMarket(query, observations)
}
