import { randomUUID } from 'node:crypto'
import { constants, createWriteStream } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, open, readdir, realpath, rm } from 'node:fs/promises'
import { basename, extname, join, relative } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { caseFileName, caseFilePath, type CaseFolderEntry, type CaseFileLocation, type CaseFileUpload } from '@hasarbotu/contracts'
import { previewFolderFile } from './case-file-preview.js'
import { publishWithoutOverwrite } from './field-photo-worker.js'
import { resolveUnderRoot } from './path-resolver.js'

export class CaseFilesError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code) }
}

const order = new Intl.Collator('tr-TR', { numeric: true, sensitivity: 'base' })
const errno = (error: unknown) => (error as NodeJS.ErrnoException).code
const sameFile = (first: { dev: number; ino: number }, second: { dev: number; ino: number }) => first.dev === second.dev && first.ino === second.ino
const transferLifetime = 30 * 60_000
type Transfer = CaseFileUpload & { path: string; file: string; directory: string; expires: number; offset: number; busy: boolean; complete: boolean }
type Freshness = (root: string, relativePath: string, destination?: boolean) => Promise<boolean>

type VerifyIdentity = (root: string, location: CaseFileLocation) => Promise<boolean>

export function createCaseFileOperations(roots: Readonly<Record<string, string>>, stagingRoot: string, fresh: Freshness, verifyIdentity: VerifyIdentity) {
  const transfers = new Map<string, Transfer>()

  function pathFor(location: CaseFileLocation, path: readonly string[]) {
    if (!caseFilePath.safeParse(path).success) throw new CaseFilesError(400, 'invalid_path')
    const root = Object.hasOwn(roots, location.root) ? roots[location.root] : undefined
    if (!root) throw new CaseFilesError(503, 'storage_unavailable')
    return { root, path: [location.folder, ...path].join('/') }
  }

  async function requireIdentity(root: string, location: CaseFileLocation) {
    if (!await verifyIdentity(root, location)) throw new CaseFilesError(409, 'folder_identity_unverified')
  }

  async function resolveEntry(location: CaseFileLocation, path: readonly string[], directory: boolean) {
    const scoped = pathFor(location, path)
    await requireIdentity(scoped.root, location)
    const root = await realpath(scoped.root)
    const target = resolveUnderRoot(root, scoped.path)
    const info = await lstat(target)
    if (relative(target, await realpath(target)) !== '' || info.isSymbolicLink()
      || (directory ? !info.isDirectory() : !info.isFile() || info.nlink > 1)) throw new CaseFilesError(404, 'entry_not_found')
    return { target, info, ...scoped }
  }

  async function requireFresh(root: string, path: string, destination = false) {
    if (!await fresh(root, path, destination)) throw new CaseFilesError(503, 'case_not_fresh')
  }

  async function read(location: CaseFileLocation, path: readonly string[], verifyFreshness = true) {
    const entry = await resolveEntry(location, path, false)
    if (verifyFreshness) {
      const parent = pathFor(location, path.slice(0, -1))
      await requireFresh(parent.root, parent.path)
    }
    const handle = await open(entry.target, 'r')
    try {
      const current = await resolveEntry(location, path, false)
      const info = await handle.stat()
      if (!sameFile(info, current.info) || !sameFile(info, entry.info) || info.size !== entry.info.size
        || info.mtimeMs !== entry.info.mtimeMs || info.nlink > 1) throw new CaseFilesError(409, 'entry_changed')
      return { handle, info, name: path.at(-1)! }
    } catch (error) { await handle.close(); throw error }
  }

  async function publish(location: CaseFileLocation, path: readonly string[], name: string, stage: (path: string) => Promise<void>, signal?: AbortSignal) {
    const directory = await resolveEntry(location, path, true)
    const target = resolveUnderRoot(directory.target, name)
    if (await lstat(target).then(() => true, error => { if (errno(error) === 'ENOENT') return false; throw error })) {
      throw new CaseFilesError(409, 'file_exists')
    }
    await requireFresh(directory.root, directory.path + '/' + name, true)
    const stagePath = resolveUnderRoot(directory.target, '.hb-transfer-' + randomUUID().slice(0, 8))
    const current = await resolveEntry(location, path, true)
    if (!sameFile(current.info, directory.info)) throw new CaseFilesError(409, 'entry_changed')
    try {
      signal?.throwIfAborted()
      await stage(stagePath)
      if (!sameFile((await resolveEntry(location, path, true)).info, directory.info)) throw new CaseFilesError(409, 'entry_changed')
      signal?.throwIfAborted()
      await publishWithoutOverwrite(stagePath, target)
    } catch (error) {
      if (errno(error) === 'EEXIST') throw new CaseFilesError(409, 'file_exists')
      throw error
    } finally { await rm(stagePath, { force: true }) }
  }

  async function removeExpired() {
    for (const [id, transfer] of transfers) if (!transfer.busy && transfer.expires < Date.now()) {
      transfers.delete(id)
      await rm(transfer.directory, { recursive: true, force: true })
    }
  }

  async function withTransfer<T>(location: CaseFileLocation, path: readonly string[], input: CaseFileUpload, start: boolean, run: (transfer: Transfer) => Promise<T>) {
    const scoped = pathFor(location, path)
    await requireIdentity(scoped.root, location)
    const identity = JSON.stringify([scoped.root, scoped.path, location.version, location.folderIdentity])
    await removeExpired()
    let transfer = transfers.get(input.id)
    if (!transfer && start) {
      const pending = [...transfers.values()].filter(item => !item.complete)
      if (pending.length >= 8 || pending.filter(item => item.owner === input.owner).length >= 2) throw new CaseFilesError(429, 'upload_capacity')
      if (transfers.size >= 1000) {
        const previous = [...transfers.entries()].find(([, item]) => item.complete && !item.busy)
        if (previous) transfers.delete(previous[0])
      }
      transfer = { ...input, path: identity, directory: '', file: '', offset: 0, expires: Date.now() + transferLifetime, busy: true, complete: false }
      transfers.set(input.id, transfer)
      try {
        await mkdir(stagingRoot, { recursive: true })
        transfer.directory = await mkdtemp(join(stagingRoot, 'upload-'))
        transfer.file = join(transfer.directory, 'content')
        const handle = await open(transfer.file, 'wx', 0o600)
        await handle.close()
      } catch (error) {
        transfers.delete(input.id)
        if (transfer.directory) await rm(transfer.directory, { recursive: true, force: true })
        throw error
      }
    } else {
      if (!transfer || transfer.path !== identity || transfer.owner !== input.owner || transfer.size !== input.size) {
        throw new CaseFilesError(409, 'upload_not_found')
      }
      if (transfer.busy) throw new CaseFilesError(409, 'upload_busy')
      transfer.busy = true
    }
    try { return await run(transfer) }
    finally { transfer.busy = false; transfer.expires = Date.now() + transferLifetime }
  }

  return {
    removeExpired,
    async list(location: CaseFileLocation, path: readonly string[]) {
      const entry = await resolveEntry(location, path, true)
      const items = (await readdir(entry.target, { withFileTypes: true })).filter(item => caseFileName.safeParse(item.name).success)
      const entries: CaseFolderEntry[] = []
      for (let index = 0; index < items.length; index += 32) {
        const batch = await Promise.all(items.slice(index, index + 32).map(async (item): Promise<CaseFolderEntry | null> => {
          if (item.isDirectory()) return { kind: 'directory', name: item.name }
          if (!item.isFile()) return null
          const info = await lstat(join(entry.target, item.name)).catch(() => null)
          if (!info?.isFile() || info.nlink > 1) return null
          return { kind: 'file', name: item.name, size: info.size, modifiedAt: info.mtime.toISOString() }
        }))
        for (const item of batch) if (item) entries.push(item)
      }
      if (!sameFile(entry.info, (await resolveEntry(location, path, true)).info)) throw new CaseFilesError(409, 'entry_changed')
      entries.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || order.compare(a.name, b.name))
      return { kind: 'listed', rootName: basename(location.folder), locationVersion: location.version, entries }
    },
    download: read,
    async preview(location: CaseFileLocation, path: readonly string[], page: number) {
      const { handle, info, name } = await read(location, path)
      try { return await previewFolderFile(name, handle, info, page) }
      finally { await handle.close() }
    },
    async copy(location: CaseFileLocation, path: readonly string[], source: readonly string[], names: readonly string[], signal?: AbortSignal) {
      const deadline = Date.now() + 65_000
      await resolveEntry(location, source, true)
      const parent = pathFor(location, source)
      await requireFresh(parent.root, parent.path)
      const unique = new Set(names)
      let count = 0
      for (const name of unique) {
        signal?.throwIfAborted()
        if (Date.now() >= deadline) break
        const extension = extname(name)
        const stem = name.slice(0, name.length - extension.length)
        try {
          const { handle } = await read(location, [...source, name], false)
          try {
            for (let attempt = 1; attempt <= 1000; attempt++) {
              const suffix = attempt === 1 ? '' : ` (${attempt})`
              const copyName = stem.slice(0, 255 - extension.length - suffix.length) + suffix + extension
              if (!caseFileName.safeParse(copyName).success) break
              try {
                await publish(location, path, copyName, async stage => {
                  await pipeline(handle.createReadStream({ start: 0, autoClose: false }), createWriteStream(stage, { flags: 'wx' }), { signal })
                }, signal)
                count++
                break
              } catch (error) { if (error instanceof CaseFilesError && error.code === 'file_exists') continue; throw error }
            }
          } finally { await handle.close() }
        } catch (error) {
          if (error instanceof CaseFilesError && error.code === 'case_not_fresh') {
            if (count === 0) throw error
            return { kind: 'copied', count, skipped: unique.size - count, syncPending: true }
          }
          if (!(error instanceof CaseFilesError) && !['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(errno(error) ?? '')) throw error
        }
      }
      return { kind: 'copied', count, skipped: unique.size - count }
    },
    upload(location: CaseFileLocation, path: readonly string[], input: CaseFileUpload, offset: number, chunk: Buffer) {
      return withTransfer(location, path, input, offset === 0, async transfer => {
        if (offset + chunk.length > input.size || offset > transfer.offset) throw new CaseFilesError(409, 'upload_offset')
        if (transfer.complete) return { offset: transfer.offset }
        const handle = await open(transfer.file, 'r+')
        try {
          if (offset < transfer.offset) {
            const previous = Buffer.alloc(chunk.length)
            if (offset + chunk.length > transfer.offset || (await handle.read(previous, 0, previous.length, offset)).bytesRead !== chunk.length
              || !previous.equals(chunk)) throw new CaseFilesError(409, 'upload_offset')
          } else {
            const written = await handle.write(chunk, 0, chunk.length, offset)
            if (written.bytesWritten !== chunk.length) throw new CaseFilesError(503, 'upload_write_failed')
            transfer.offset += chunk.length
          }
          return { offset: transfer.offset }
        } finally { await handle.close() }
      })
    },
    async finish(location: CaseFileLocation, path: readonly string[], input: CaseFileUpload, signal?: AbortSignal) {
      return withTransfer(location, path, input, input.size === 0, async transfer => {
        if (transfer.offset !== input.size) throw new CaseFilesError(409, 'upload_incomplete')
        if (!transfer.complete) {
          await publish(location, path.slice(0, -1), path.at(-1)!, stage => copyFile(transfer.file, stage, constants.COPYFILE_EXCL), signal)
          transfer.complete = true
          await rm(transfer.directory, { recursive: true, force: true })
        }
        return { kind: 'copied', count: 1, skipped: 0 }
      })
    },
  }
}
