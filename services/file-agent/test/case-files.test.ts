import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createCaseFileOperations } from '../src/case-files.js'

let temporary: string | undefined
afterEach(async () => { if (temporary) await rm(temporary, { recursive: true, force: true }) })

it('uses the central case directory and preserves existing files across upload and copy', async () => {
  temporary = await mkdtemp(join(tmpdir(), 'hb-case-files-'))
  const root = join(temporary, 'storage')
  const folder = join(root, 'case')
  await mkdir(join(folder, 'evrak'), { recursive: true })
  await writeFile(join(folder, 'örnek.txt'), 'mevcut belge')
  const operations = createCaseFileOperations({ office: root }, join(temporary, 'stage'), async () => true)
  const location = { root: 'office', folder: 'case', version: 1 }
  expect(await operations.list(location, [])).toMatchObject({ entries: [{ name: 'evrak' }, { name: 'örnek.txt' }] })
  expect(await operations.preview(location, ['örnek.txt'], 1)).toEqual({ kind: 'text', text: 'mevcut belge' })
  const download = await operations.download(location, ['örnek.txt'])
  try { expect((await download.handle.readFile()).toString()).toBe('mevcut belge') }
  finally { await download.handle.close() }
  expect(await operations.copy(location, ['evrak'], [], ['örnek.txt'])).toEqual({ kind: 'copied', count: 1, skipped: 0 })
  expect(await readFile(join(folder, 'evrak', 'örnek.txt'), 'utf8')).toBe('mevcut belge')
  const upload = { id: 'baad3391-cd13-419a-a33a-4ba5acfe40fa', owner: '7a00ad53-f65e-4442-ba92-1ade003bc8b6', size: 5 }
  expect(await operations.upload(location, ['evrak', 'yeni.txt'], upload, 0, Buffer.from('ye'))).toEqual({ offset: 2 })
  expect(await operations.upload(location, ['evrak', 'yeni.txt'], upload, 0, Buffer.from('ye'))).toEqual({ offset: 2 })
  await expect(operations.upload(location, ['evrak', 'yeni.txt'], upload, 0, Buffer.from('no'))).rejects.toMatchObject({ status: 409 })
  expect(await operations.upload(location, ['evrak', 'yeni.txt'], upload, 2, Buffer.from('nil'))).toEqual({ offset: 5 })
  await operations.finish(location, ['evrak', 'yeni.txt'], upload)
  await operations.finish(location, ['evrak', 'yeni.txt'], upload)
  expect(await readFile(join(folder, 'evrak', 'yeni.txt'), 'utf8')).toBe('yenil')
  const stale = createCaseFileOperations({ office: root }, join(temporary, 'stage'), async () => false)
  await expect(stale.download(location, ['örnek.txt'])).rejects.toMatchObject({ status: 503 })
  const staleDestination = createCaseFileOperations({ office: root }, join(temporary, 'stage'), async (_root, _path, destination) => !destination)
  await expect(staleDestination.copy(location, ['evrak'], [], ['örnek.txt'])).rejects.toMatchObject({ status: 503, code: 'case_not_fresh' })
  await expect(operations.list(location, ['..'])).rejects.toMatchObject({ status: 400 })
})
