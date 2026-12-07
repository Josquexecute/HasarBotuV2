import { realpath } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { isAbsolute, parse, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { caseFileName } from '@hasarbotu/contracts'
import { CaseFilesError } from './case-files.js'
import { resolveUnderRoot } from './path-resolver.js'

// Windows volume GUID paths need the native resolver. Keep the GUID for the actual I/O.
export const nativeStoragePath = promisify(realpath.native)
const volumePrefix = /^\\\\\?\\Volume\{[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}\\/iu
const uncPrefix = /^\\\\[^\\?.][^\\]*\\[^\\]+\\/u

export function isStableArchivePath(root: string) {
  return isAbsolute(root) && (process.platform !== 'win32' || volumePrefix.test(root) || uncPrefix.test(root))
}

export async function ordinaryStorageRoot(configuredRoot: string) {
  if (!isAbsolute(configuredRoot)) throw new CaseFilesError(503, 'storage_unavailable')
  const root = resolve(configuredRoot)
  try {
    const anchor = parse(root).root
    let current = anchor
    for (const segment of root.slice(anchor.length).split(sep).filter(Boolean)) {
      current = resolve(current, segment)
      const info = await lstat(current)
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error()
    }
    return { root, canonical: await nativeStoragePath(root) }
  } catch {
    throw new CaseFilesError(503, 'storage_unavailable')
  }
}

export async function browseValueLossArchive(configuredRoot: string, path: readonly string[], signal: AbortSignal) {
  const { root, canonical } = await ordinaryStorageRoot(configuredRoot)
  const directory = path.length === 0 ? root : resolveUnderRoot(root, path.join('/'))
  const info = await lstat(directory)
  const expected = resolve(canonical, relative(root, directory))
  if (!info.isDirectory() || info.isSymbolicLink() || relative(expected, await nativeStoragePath(directory))) {
    throw new CaseFilesError(404, 'entry_not_found')
  }
  const children = await readdir(directory, { withFileTypes: true })
  if (children.length > 2000) throw new CaseFilesError(413, 'archive_directory_too_large')
  const entries = []
  for (const child of children) {
    signal.throwIfAborted()
    if ((!child.isDirectory() && !child.isFile()) || !caseFileName.safeParse(child.name).success) continue
    const target = resolveUnderRoot(root, [...path, child.name].join('/'), Number.MAX_SAFE_INTEGER)
    const entry = await lstat(target)
    if (entry.isSymbolicLink() || (!entry.isDirectory() && (!entry.isFile() || entry.nlink > 1))) continue
    if (relative(resolve(canonical, relative(root, target)), await nativeStoragePath(target))) continue
    entries.push({ name: child.name, kind: entry.isDirectory() ? 'folder' : 'document', size: entry.isFile() ? entry.size : null, modifiedAt: entry.mtime.toISOString() })
  }
  if (relative(expected, await nativeStoragePath(directory))) throw new CaseFilesError(409, 'entry_changed')
  const relativePath = relative(root, directory)
  return { path: relativePath ? relativePath.split(sep) : [], entries, omitted: children.length - entries.length }
}

export async function readValueLossArchivePdf(configuredRoot: string, path: readonly string[], modifiedAt: string, size: number, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (!/\.pdf$/iu.test(path.at(-1) ?? '') || size > 24 * 1024 * 1024) throw new CaseFilesError(400, 'research_pdf_required')
  const { root, canonical } = await ordinaryStorageRoot(configuredRoot)
  const target = resolveUnderRoot(root, path.join('/'))
  const expected = resolve(canonical, relative(root, target))
  const before = await lstat(target)
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || relative(expected, await nativeStoragePath(target))
    || before.size !== size || before.mtime.toISOString() !== modifiedAt) throw new CaseFilesError(409, 'entry_changed')
  const handle = await open(target, 'r')
  try {
    const opened = await handle.stat()
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1
      || opened.size !== before.size || opened.mtimeMs !== before.mtimeMs || opened.ctimeMs !== before.ctimeMs
      || relative(expected, await nativeStoragePath(target))) throw new CaseFilesError(409, 'entry_changed')
    const bytes = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      signal?.throwIfAborted()
      const { bytesRead } = await handle.read(bytes, offset, size - offset, offset)
      if (!bytesRead) throw new CaseFilesError(409, 'entry_changed')
      offset += bytesRead
    }
    const after = await handle.stat()
    if (after.size !== size || after.nlink !== 1 || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
      throw new CaseFilesError(409, 'entry_changed')
    }
    if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new CaseFilesError(400, 'research_pdf_required')
    return bytes
  } finally { await handle.close() }
}

export async function scanValueLossArchive(configuredRoot: string, signal: AbortSignal) {
  const folders: Awaited<ReturnType<typeof browseValueLossArchive>>[] = []
  const queue: string[][] = [[]]
  const sizes = new Map<number, number>()
  let total = 0
  while (queue.length && folders.length < 256 && total < 2000) {
    const directory = queue.shift()!
    const page = await browseValueLossArchive(configuredRoot, directory, signal)
    if (total + page.entries.length > 2000) { queue.unshift(directory); break }
    total += page.entries.length
    folders.push(page)
    for (const child of page.entries) {
      if (child.kind === 'folder') queue.push([...page.path, child.name])
      else if (child.size !== null) sizes.set(child.size, (sizes.get(child.size) ?? 0) + 1)
    }
  }
  return { folders, truncated: queue.length > 0, equalSizeGroups: [...sizes.values()].filter(count => count > 1).length }
}
