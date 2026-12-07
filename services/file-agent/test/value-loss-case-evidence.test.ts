import { expect, it } from 'vitest'
import { readCaseResearchEvidence } from '../src/value-loss-research/case-evidence.js'
import { vi } from 'vitest'
import { createCanvas } from '@napi-rs/canvas'
import { researchDigest } from '../src/value-loss-research/case-package.js'
import { saveResearchTsb } from '../src/value-loss-research/capture.js'
import * as research from '../src/value-loss-research/index.js'
import { findDamageReviewSource } from '../src/value-loss-research/case-acceptance.js'
import { parseReportEvidence, type ReportEvidence } from '../src/value-loss-research/report.js'

const input = {
  path: ['Arastirma'], accidentDay: '2026-01-10', code: '144-1282', type: 'COROLLA 1.8 HYBRID DREAM E-CVT',
  mileageToleranceKm: 5000, vehicle: { brand: 'TOYOTA', model: 'Corolla', modelYear: 2022, trim: 'Dream', engine: '122 HP',
    fuel: 'Hibrit', transmission: 'E-CVT', body: 'Sedan', mileageKm: 64000, damageHistory: 'Hasarsız' },
}
it('publishes an application TSB capture once and verifies the original assets on read', async () => {
  const image = createCanvas(320, 160).toBuffer('image/png')
  const workbook = Buffer.from('synthetic workbook bytes')
  const period = { kind: 'current' } as const
  const observedAt = new Date().toISOString()
  const vehicle = { code: input.code, brand: input.vehicle.brand, type: input.type, modelYear: input.vehicle.modelYear }
  const observation = { ...period, vehicle, observedAt, amountKurus: 10_000,
    url: 'https://www.tsb.org.tr/content/InsuranceExcelFiles/sample.xlsx', captureSha256: researchDigest(image) }
  const result = { status: 'verified' as const, format: 'xlsx' as const, amountKurus: observation.amountKurus,
    observation, sha256: researchDigest(workbook), sheet: 'Source', workbookReader: 'test', address: 'E2', yearAddress: 'E1' }
  const worker = vi.spyOn(research, 'runValueLossResearch').mockResolvedValueOnce({ ...result, workbookBytes: workbook }).mockResolvedValue(result)
  const stored = new Map<string, Buffer>()
  const publish = async (name: string, data: Buffer) => {
    if (stored.size) throw new Error('workspace publication pending sync')
    stored.set(name, data)
  }
  const fileAccess = {
    async list(path: readonly string[]) { return path.length === 1 ? [...stored.keys()] : [] },
    async read(path: readonly string[], limit: number) {
      const data = stored.get(path.at(-1)!)
      if (!data || data.length > limit) throw new Error('missing or oversized source')
      return data
    },
  }
  try {
    const capture = { period, vehicle, observedAt, amountKurus: observation.amountKurus,
      url: observation.url, screenshot: image.toString('base64') }
    const saved = await saveResearchTsb(capture, publish, 'single-file')
    expect([...stored.keys()]).toEqual([saved.name])
    const checked = await readCaseResearchEvidence(input, fileAccess, new Date(), true)
    expect(checked.summary.currentTsb.status).toBe('verified')
    expect(checked.assets['tsb-guncel/workbook.xlsx']).toEqual(workbook)
    expect(checked.assets['tsb-guncel/ekran.png']).toEqual(image)

    const modified = JSON.parse(stored.get(saved.name)!.toString())
    modified.workbookBase64 = Buffer.from('different bytes').toString('base64')
    stored.set(saved.name, Buffer.from(JSON.stringify(modified)))
    expect((await readCaseResearchEvidence(input, fileAccess)).summary.currentTsb.status).toBe('review')

    stored.clear()
    worker.mockResolvedValueOnce({ ...result, workbookBytes: workbook })
    const legacy = await saveResearchTsb(capture, async (name, data) => { stored.set(name, data) })
    expect(legacy.name.endsWith('.png')).toBe(true)
    expect(stored.size).toBe(3)
    expect((await readCaseResearchEvidence(input, fileAccess)).summary.currentTsb.status).toBe('verified')
  } finally { worker.mockRestore() }
})

it('checks case evidence sources independently and leaves an empty market incomplete', async () => {
  let marketStarted = false
  const result = await readCaseResearchEvidence(input, {
    async read() {
      await Promise.resolve()
      expect(marketStarted).toBe(true)
      throw new Error('source not available')
    },
    async list(path) {
      if (path.length === 1) return []
      expect(path).toEqual(['Arastirma', 'rayic'])
      marketStarted = true
      return []
    },
  })
  expect(result.summary).toEqual({
    currentTsb: { status: 'review' }, historicalTsb: { status: 'review' }, market: { status: 'insufficient', count: 0 },
  })
  expect(result.assets).toEqual({})
})

it('builds an immutable named archive only with five distinct screenshots and every source', async () => {
  const { buildCaseResearchZip, researchDigest } = await import('../src/value-loss-research/case-package.js')
  const { unzipSync } = await import('fflate')
  const names = ['tsb-guncel', 'tsb-kaza-gunu', 'rayic-1', 'rayic-2', 'rayic-3']
  const assets = Object.fromEntries([
    ...names.flatMap(name => [[name + '/ekran.png', Buffer.from(name)], [name + '/kaynak.json', Buffer.from('{}')]]),
    ['tsb-guncel/workbook.xlsx', Buffer.from('test current')],
    ['tsb-kaza-gunu/workbook.xls', Buffer.from('test historical')],
    ['eksper-raporu.pdf', Buffer.from('test report')],
  ])
  const packed = buildCaseResearchZip(assets, { caseId: 'test' })!
  expect(buildCaseResearchZip(assets, { caseId: 'test' })?.hash).toBe(packed.hash)
  const unpacked = unzipSync(packed.bytes)
  const manifest = JSON.parse(Buffer.from(unpacked['manifest.json']!).toString('utf8')) as { proof: { name: string; sha256: string }[] }
  expect(manifest.proof).toHaveLength(13)
  expect(manifest.proof.every(entry => researchDigest(unpacked[entry.name]!) === entry.sha256)).toBe(true)
  const binding = Buffer.from('operator association record')
  const accepted = buildCaseResearchZip({ ...assets, 'hasar-arac-bagi.json': binding }, {
    damageRowAssociation: 'operator-confirmed', caseAcceptance: 'accepted',
  })!
  const finalManifest = JSON.parse(Buffer.from(unzipSync(accepted.bytes)['manifest.json']!).toString('utf8'))
  expect(finalManifest).toMatchObject({ status: 'complete', damageRowAssociation: 'operator-confirmed', caseAcceptance: 'accepted' })
  expect(finalManifest.proof).toContainEqual({ name: 'hasar-arac-bagi.json', sha256: researchDigest(binding) })
  const { requireApplicationAcceptancePackage } = await import('../src/value-loss-research/case-acceptance.js')
  const context = { organizationId: 'organization', applicationId: 'application', entryId: 'entry',
    reportSha256: researchDigest(assets['eksper-raporu.pdf']!), vehicleIndex: 1 }
  const applicationAssets = { ...assets, 'hasar-arac-bagi.json': binding }
  const metadata = { version: 1, ownerKind: 'value_loss_application', technicalPilot: false, ...context }
  const filed = buildCaseResearchZip(applicationAssets, metadata)!
  const pilot = buildCaseResearchZip(applicationAssets, { ...metadata, technicalPilot: true })!
  expect(() => requireApplicationAcceptancePackage(filed.bytes, filed.hash, context, binding)).not.toThrow()
  expect(() => requireApplicationAcceptancePackage(filed.bytes, pilot.hash, context, binding)).toThrow('research_package_changed')
  expect(() => requireApplicationAcceptancePackage(pilot.bytes, pilot.hash, context, binding)).toThrow('research_evidence_incomplete')
  expect(() => requireApplicationAcceptancePackage(filed.bytes, filed.hash, { ...context, organizationId: 'other' }, binding))
    .toThrow('research_evidence_incomplete')
  expect(() => requireApplicationAcceptancePackage(filed.bytes, filed.hash, context, Buffer.from('another damage binding')))
    .toThrow('research_binding_required')
  expect(buildCaseResearchZip({ ...assets, 'rayic-3/ekran.png': assets['rayic-2/ekran.png']! }, {})).toBeUndefined()
  delete assets['tsb-kaza-gunu/workbook.xls']
  expect(buildCaseResearchZip(assets, {})).toBeUndefined()
})

it('retries market without reading a completed workbook', async () => {
  const result = await readCaseResearchEvidence({ ...input, scope: 'market' }, {
    async read() { throw new Error('unexpected_workbook_read') },
    async list() { return [] },
  })
  expect(result.summary.market).toEqual({ status: 'insufficient', count: 0 })
  expect(result.assets).toEqual({})
})

it('publishes an independent PNG through the authenticated-folder writer and preserves it on a failed retry', async () => {
  const { mkdtemp, mkdir, writeFile, readFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createCanvas } = await import('@napi-rs/canvas')
  const { createCaseFileOperations } = await import('../src/case-files.js')
  const { createResearchPublisher } = await import('../src/value-loss-research/case-publication.js')
  const { matchesCaseFolder } = await import('../src/folder-identity.js')
  const directory = await mkdtemp(join(tmpdir(), 'hb-research-publish-'))
  const root = join(directory, 'office')
  const folder = join(root, 'case')
  const workspaceId = '01900000-0000-7000-8000-000000000001'
  const owner = '01900000-0000-7000-8000-000000000002'
  const location = { root: 'office', folder: 'case', version: 1, folderIdentity: { kind: 'workspace' as const, workspaceId } }
  const bytes = createCanvas(320, 160).toBuffer('image/png')
  try {
    await mkdir(join(folder, 'Arastirma'), { recursive: true })
    await writeFile(join(folder, '.hasarbotu-workspace.json'), JSON.stringify({ schemaVersion: 'hasarbotu-workspace/1', workspaceId }))
    const operations = createCaseFileOperations({ office: root }, join(directory, 'stage'), async () => true,
      (storage, selected) => matchesCaseFolder(storage, selected.folder, selected.folderIdentity))
    const publish = createResearchPublisher(operations, async (where, path) => {
      const { handle } = await operations.download(where, path)
      try { return await handle.readFile() } finally { await handle.close() }
    })
    const path = ['Arastirma', 'TSB-Guncel.png']
    await publish(location, path, owner, bytes, new AbortController().signal)
    await publish(location, path, owner, bytes, new AbortController().signal)
    const cancelled = new AbortController()
    cancelled.abort()
    await expect(publish(location, ['Arastirma', 'TSB-Tarihsel.png'], owner, bytes, cancelled.signal)).rejects.toThrow()
    expect(await readFile(join(folder, ...path))).toEqual(bytes)
    const list = await operations.list(location, ['Arastirma'])
    expect(list.entries).toMatchObject([{ name: 'TSB-Guncel.png' }])
  } finally { await rm(directory, { recursive: true, force: true }) }
})

it('keeps research completion independent of final acceptance and requires verified rows', async () => {
  const { bindingRecordName, matchesBindingRecord, researchCaseAcceptance } = await import('../src/value-loss-research/case-acceptance.js')
  const secret = Buffer.from('test secret')
  const context = { organizationId: 'office', caseId: 'case', reportPath: ['report.pdf'], reportSha256: 'hash', vehicleIndex: 0 }
  const proof = Buffer.from(JSON.stringify({ ...context, status: 'operator-confirmed', version: 2 }))
  const name = bindingRecordName(secret, proof)
  expect(matchesBindingRecord(secret, name, proof, context)).toBe(true)
  expect(matchesBindingRecord(secret, name, proof, { ...context, vehicleIndex: 1 })).toBe(false)
  expect(matchesBindingRecord(secret, name, proof, { ...context, reportPath: ['other.pdf'] })).toBe(false)
  expect(matchesBindingRecord(secret, name, proof, { ...context, caseId: 'other' })).toBe(false)
  expect(matchesBindingRecord(secret, name, Buffer.concat([proof, Buffer.from(' ')]), context)).toBe(false)
  expect(researchCaseAcceptance(true, false, false, false)).toBe('pending')
  expect(() => researchCaseAcceptance(true, false, true, false)).toThrow('research_binding_required')
  expect(() => researchCaseAcceptance(false, true, true, false)).toThrow('research_evidence_incomplete')
  expect(() => researchCaseAcceptance(true, true, true, true)).toThrow('research_binding_required')
  expect(researchCaseAcceptance(true, true, false, false)).toBe('pending')
  expect(researchCaseAcceptance(true, true, true, false)).toBe('accepted')
})

it('accepts a physical-page source for the selected role and rejects the other vehicle and an unrelated amount', () => {
  const text = ['Sigortalı Araç', 'Plaka: 06AAA111', 'Magdur Arac', 'Plaka: 06AAA222', 'Parça Toplamı: 4.500,00']
    .map((line, index): ReportEvidence => ({ text: line, page: 2, box: [20, 30 + 12 * index, 160, 40 + 12 * index], method: 'pdf-text' }))
  const report = { ...parseReportEvidence(text), text, pageCount: 2 }
  const selection = { page: 2, firstTablePage: 2, lastTablePage: 2, excerpt: 'Mağdur Araç' }
  expect(findDamageReviewSource(report, 1, selection)).toEqual(text[2])
  expect(findDamageReviewSource(report, 1, { ...selection, excerpt: '06AAA222' })).toEqual(text[3])
  expect(findDamageReviewSource(report, 1, { ...selection, excerpt: '06AAA111' })).toBeUndefined()
  expect(findDamageReviewSource(report, 1, { ...selection, excerpt: 'Parça Toplamı' })).toBeUndefined()
  expect(findDamageReviewSource(report, 1, { ...selection, lastTablePage: 3 })).toBeUndefined()
})
