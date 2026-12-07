import type { CaseResearchMarketCapture, CaseResearchTsbCapture } from '@hasarbotu/contracts'
import { CaseFilesError } from '../case-files.js'
import { runValueLossResearch } from './index.js'
import { researchDigest } from './case-package.js'
import { buildMarketCapture, checkResearchPng } from './market-store.js'

type Save = (name: string, bytes: Buffer) => Promise<void>

export async function saveResearchListing(input: CaseResearchMarketCapture, save: Save, observedAt = new Date().toISOString()) {
  const { screenshot, confirmed, ...details } = input
  const image = Buffer.from(screenshot, 'base64')
  const { capture, payload } = await buildMarketCapture({
    ...details, observedAt, status: 'active', operatorConfirmed: confirmed,
  }, image).catch(() => { throw new CaseFilesError(422, 'research_capture_invalid') })
  await save('capture-' + researchDigest(Buffer.from(payload)) + '.json', Buffer.from(payload))
  return { sha256: capture.evidenceSha256 }
}

export async function saveResearchTsb(input: CaseResearchTsbCapture, save: Save, storage: 'separate-files' | 'single-file' = 'separate-files') {
  const { period, vehicle, screenshot, channel, ...source } = input
  const captureAge = Date.now() - Date.parse(source.observedAt)
  const maxAge = channel === 'operator-browser' ? 600_000 : 120_000
  if (captureAge < -30_000 || captureAge > maxAge) throw new CaseFilesError(409, 'research_capture_expired')
  const workbookPath = period.kind === 'historical' ? /^\/content\/InsuranceArchives\//iu : /^\/content\/InsuranceExcelFiles\//iu
  if (channel === 'operator-browser' && !workbookPath.test(new URL(source.url).pathname)) {
    throw new CaseFilesError(422, 'research_period_link_mismatch')
  }
  const image = Buffer.from(screenshot, 'base64')
  await checkResearchPng(image).catch(() => { throw new CaseFilesError(422, 'research_capture_invalid') })
  const captureSha256 = researchDigest(image)
  const result = await runValueLossResearch({ kind: 'tsb-download', vehicle, period,
    capture: { ...period, ...source, vehicle, captureSha256 } })
  if (result.status !== 'verified' || !('workbookBytes' in result)) {
    const status = 'httpStatus' in result ? result.httpStatus : undefined
    if (status === 401 || status === 403 || status === 429) throw new CaseFilesError(429, 'research_source_restricted')
    throw new CaseFilesError(422, 'research_source_unverified')
  }
  const { workbookBytes, ...manifest } = result
  const name = 'TSB-' + (period.kind === 'current' ? 'Guncel' : period.day) + '-'
    + source.observedAt.replace(/\D/gu, '') + '-' + captureSha256.slice(0, 16)
  const metadata = { ...manifest, captureChannel: channel ?? 'desktop' }
  const workbook = Buffer.from(workbookBytes)
  let savedName = name + '.png'
  if (storage === 'single-file') {
    // The next publication may wait for pCloud to attest the preceding write.
    savedName = name + '.single.json'
    await save(savedName, Buffer.from(JSON.stringify({ ...metadata,
      workbookBase64: workbook.toString('base64'), pngBase64: image.toString('base64'),
    })))
  } else {
    await save(savedName, image)
    await save(name + '.' + result.format, workbook)
    await save(name + '.json', Buffer.from(JSON.stringify(metadata, null, 2)))
  }
  return { status: 'verified' as const, amountKurus: result.amountKurus, source: source.url, name: savedName }
}
