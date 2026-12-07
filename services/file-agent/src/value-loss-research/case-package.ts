import { createHash } from 'node:crypto'
import { zipSync } from 'fflate'

const pngNames = ['tsb-guncel', 'tsb-kaza-gunu', 'rayic-1', 'rayic-2', 'rayic-3']
const workbookNames = pngNames.slice(0, 2)
export const researchDigest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

export function buildCaseResearchZip(assets: Readonly<Record<string, Uint8Array>>, metadata: object, partial = false) {
  if (!assets['eksper-raporu.pdf']) return undefined
  const folders = pngNames.filter(folder => assets[folder + '/ekran.png'])
  if (partial ? folders.length === 0 || folders.length === 5 : folders.length !== 5) return undefined
  const workbooks = workbookNames.filter(folder => folders.includes(folder))
  const supplementary = ['hasar-arac-bagi.json', 'motor-yakit-dogrulamasi.json'].filter(name => assets[name])
  if (Object.keys(assets).length !== 1 + folders.length * 2 + workbooks.length + supplementary.length) return undefined
  for (const folder of folders) {
    if (!assets[folder + '/ekran.png'] || !assets[folder + '/kaynak.json']) return undefined
  }
  if (workbooks.some(folder => Boolean(assets[folder + '/workbook.xls']) === Boolean(assets[folder + '/workbook.xlsx']))) {
    return undefined
  }
  if (new Set(folders.map(folder => researchDigest(assets[folder + '/ekran.png']!))).size !== folders.length) return undefined
  const names = Object.keys(assets).sort()
  const proof = names.map(name => ({ name, sha256: researchDigest(assets[name]!) }))
  const ordered: Record<string, Uint8Array> = Object.fromEntries(names.map(name => [name, assets[name]!]))
  ordered['manifest.json'] = Buffer.from(JSON.stringify({ ...metadata, status: partial ? 'partial' : 'complete', proof }, null, 2))
  const bytes = Buffer.from(zipSync(ordered, { level: 0, mtime: new Date('2000-01-01T12:00:00Z') }))
  const hash = researchDigest(bytes)
  return { bytes, hash, name: 'Deger-Kaybi-Arastirma-' + (partial ? 'Kismi-' : '') + hash.slice(0, 24) + '.zip' }
}
