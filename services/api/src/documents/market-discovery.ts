import { parseListingUrl } from '@hasarbotu/contracts'

import type { ValueLossMarketCandidate } from '@hasarbotu/contracts'

const endpoint = 'https://www.kimbulur.com/api/v1/listings'
const norm = (value: string) => value.normalize('NFC').toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const ceiling = 1024 * 1024
const fold = (value: string) => norm(value).normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ı', 'i')

export async function discoverPublicMarket(input: { brand: string; model: string; modelYear: number
  mileageKm?: number | undefined; q?: string | undefined; yakit?: string | undefined
  vites?: string | undefined; kasa?: string | undefined; titleHints?: readonly string[]
  }, fetcher: typeof fetch = fetch) {
  const slugs = [input.brand, input.model].map(value => norm(value).normalize('NFD')
    .replace(/\p{M}/gu, '').replaceAll('ı', 'i').replaceAll(' ', '-'))
  if (!slugs.every(value => /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(value))) {
    return { items: [], blocked: false, unavailable: false }
  }
  const year = String(input.modelYear)
  const url = new URL(endpoint)
  url.search = new URLSearchParams({ category: ['vasita', 'otomobil', ...slugs].join('/'),
    yil_min: year, yil_max: year, sort: 'newest', per_page: '60' }).toString()
  for (const key of ['q', 'yakit', 'vites', 'kasa'] as const) {
    const value = input[key]
    if (value) url.searchParams.set(key, value)
  }
  const reference = input.mileageKm
  if (reference !== undefined) {
    url.searchParams.set('km_min', String(Math.max(0, reference - 100_000)))
    url.searchParams.set('km_max', String(reference + 100_000))
  }
  const response = await fetcher(url.href, { redirect: 'error', signal: AbortSignal.timeout(9000),
    headers: { accept: 'application/json' } })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    return { items: [], blocked: [401, 403, 429].includes(response.status), unavailable: true }
  }
  const decoder = new TextDecoder()
  let length = 0
  let text = ''
  for await (const chunk of response.body.values()) {
    length += chunk.byteLength
    if (length > ceiling) return { items: [], blocked: false, unavailable: true }
    text += decoder.decode(chunk, { stream: true })
  }
  const payload = JSON.parse(text + decoder.decode()) as { data?: unknown }
  if (!Array.isArray(payload.data)) return { items: [], blocked: false, unavailable: true }
  const items: (ValueLossMarketCandidate & { score: number })[] = []
  const hints = (input.titleHints ?? []).map(fold).filter(Boolean)
  const ids = new Set<string>()
  const model = ' ' + norm(input.model) + ' '
  const brand = ' ' + norm(input.brand) + ' '
  if (model === '  ' || brand === '  ') return { items: [], blocked: false, unavailable: false }
  for (const candidate of payload.data.slice(0, 60)) {
    const url = typeof candidate?.url === 'string' ? parseListingUrl(candidate.url) : undefined
    const title = typeof candidate?.title === 'string' ? ' ' + norm(candidate.title) + ' ' : ''
    const listedYear = String(candidate?.attributes?.yil ?? '')
    if (!url || url.provider !== 'kimbulur' || ids.has(url.id) || !title.includes(model) || !title.includes(brand)
      || candidate?.is_active === false
      || (listedYear ? listedYear !== year : !title.includes(' ' + year + ' '))
      || candidate?.price?.currency !== 'TRY' || typeof candidate.price.amount !== 'number') continue
    const foldedTitle = ' ' + fold(title) + ' '
    if (/\b(?:kapora|pesinat|taksit|temsili|satildi)\b/u.test(foldedTitle)) continue
    if (Array.isArray(candidate.images) && candidate.images.some((image: unknown) =>
      typeof image === 'string' && /^https:\/\/images\.unsplash\.com\//iu.test(image))) continue
    const rawMileage = String(candidate.attributes?.km ?? candidate.attributes?.kilometre ?? '').trim()
    const mileageText = rawMileage || /\b(\d{1,3}(?:\.\d{3})+|\d{1,7})\s*km\b/iu.exec(candidate.title)?.[1] || ''
    const mileageKm = /^(?:\d{1,7}|\d{1,3}(?:\.\d{3}){1,2})(?:\s*km)?$/iu.test(mileageText)
      ? Number(mileageText.replace(/[^0-9]/gu, '')) : undefined
    if (reference !== undefined && mileageKm !== undefined && Math.abs(mileageKm - reference) > 100_000) continue
    const amountKurus = Math.round(candidate.price.amount * 100)
    if (!Number.isSafeInteger(amountKurus) || amountKurus <= 0) continue
    ids.add(url.id)
    const score = hints.filter(hint => foldedTitle.includes(' ' + hint + ' ')).length
    items.push({ url: url.url, amountKurus, ...(mileageKm !== undefined ? { mileageKm } : {}), score,
      title: candidate.title.trim().slice(0, 200), availability: candidate.is_active === true ? 'active' : 'unknown',
      assessment: 'review', priceStatus: 'reported', damageStatus: 'unknown',
      reason: 'İlan ayrıntısından varyantı, hasar geçmişini ve koşulsuz tam satış fiyatını kontrol edin.',
      vehicle: { brand: input.brand, model: input.model, modelYear: input.modelYear },
    })
  }
  function distance(item: (typeof items)[number]) {
    return reference === undefined ? 0 : item.mileageKm === undefined ? Number.MAX_SAFE_INTEGER : Math.abs(item.mileageKm - reference)
  }
  const band = (km: number) => km <= 50_000 ? 0 : km <= 100_000 ? 1 : 2
  items.sort((left, right) => band(distance(left)) - band(distance(right))
    || right.score - left.score || distance(left) - distance(right))
  return { items: items.slice(0, 8).map(item => {
    const result: Partial<typeof item> = { ...item }
    delete result.score
    return result as Omit<typeof item, 'score'>
  }), blocked: false, unavailable: false }
}
