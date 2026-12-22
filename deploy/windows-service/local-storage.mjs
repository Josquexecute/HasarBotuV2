import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

function check(ok) {
  if (!ok) throw new Error('source_unavailable')
}

export async function ordinaryPath(root, path = '', allowMissing = false) {
  let current = root
  for (const part of path ? path.split('/') : []) {
    check(part && !/[\\:<>|"?*\x00-\x1f]|[ .]$/u.test(part))
    current = join(current, part)
    const info = await lstat(current).catch(error => {
      if (allowMissing && error.code === 'ENOENT') return null
      throw error
    })
    if (info) check(info.isDirectory() && !info.isSymbolicLink())
  }
  return current
}

// NTFS keeps the file reference across renames. A copied folder gets a new identity.
export async function fileKey(path) {
  const info = await lstat(path, { bigint: true })
  check(info.isDirectory() && !info.isSymbolicLink() && info.ino !== 0n)
  return [info.dev, info.ino, info.birthtimeNs].join('-')
}

async function checkRoot(root, key) {
  check(root && await fileKey(root) === key)
  // Windows may resolve a volume GUID or an 8.3 path to a different spelling.
  if (!root.startsWith('\\\\?\\Volume{')) check(await fileKey(await realpath(root)) === key)
}

export async function localFolderIds(profile, root, folders) {
  await checkRoot(root, profile.key)
  check(relative(profile.root, root) === '')
  const ids = new Map()
  for (const { relativePath } of folders) {
    try {
      const key = await fileKey(await ordinaryPath(root, relativePath))
      const digest = createHash('sha256').update(key).digest('hex')
      const id = profile.ids[key] ?? String(10n ** 23n + BigInt('0x' + digest.slice(0, 19)))
      check(/^\d{1,24}$/.test(id))
      ids.set(relativePath, id)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      ids.set(relativePath, null)
    }
  }
  return ids
}

export async function sha256(path) {
  const before = await lstat(path, { bigint: true })
  check(before.isFile() && !before.isSymbolicLink() && before.nlink === 1n)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  const after = await lstat(path, { bigint: true })
  check(['dev','ino','size','mtimeNs','ctimeNs'].every(field => before[field] === after[field]))
  return hash.digest('hex')
}

async function emptyWorkspace(path, id) {
  const entries = await readdir(path, { withFileTypes: true })
  for (const entry of entries) {
    const child = join(path, entry.name)
    if (entry.isDirectory()) await emptyWorkspace(child)
    else {
      check(id && entry.isFile() && entry.name === '.hasarbotu-workspace.json')
      const info = await lstat(child)
      check(info.nlink === 1 && info.size < 512 && await readFile(child, 'utf8') === JSON.stringify({ schemaVersion: 'hasarbotu-workspace/1', workspaceId: id }))
    }
  }
}

export async function checkLocal(profile, args) {
  const op = args.operation
  const scope = args['value-loss-path']
  const archive = args['value-loss-archive-file']
  const expected = args['expected-source-folder-id']
  let path = args['case-relative-path']
  const binding = scope ? (archive ? profile.archive : profile.output) : profile
  check(binding && (!op || ['workspace', 'file_destination'].includes(op)))
  if (scope) {
    check(scope === binding.providerPath && args['value-loss-folder-id'] === binding.providerFolderId &&
      args['value-loss-account-id'] === binding.providerAccountId && args['top-level-folder-name'] === binding.providerTopLevel)
    check(path === scope || path.startsWith(scope + '/'))
    path = path.slice(scope.length + 1)
    if (!archive) check(args['value-loss-sync-root'] === binding.root)
  }
  check(path || archive)
  await checkRoot(binding.root, binding.key)
  const target = await ordinaryPath(binding.root, path, Boolean(op))
  check(relative(target, args['target-root']) === '')
  if (archive) {
    check(!op && !expected && !/[\\/:]/.test(archive) && /\.pdf$/i.test(archive))
    return { CaseStatus: 'ready', ArchiveSha256: await sha256(join(target, archive)) }
  }
  if (op === 'workspace') {
    await emptyWorkspace(target, args['workspace-id']).catch(error => { if (error.code !== 'ENOENT') throw error })
  }
  if (expected) {
    check(!op && !scope)
    const id = (await localFolderIds(profile, profile.root, [{ relativePath: path }])).get(path)
    if (id !== expected) return { ErrorCode: 'PCLOUD_FOLDER_IDENTITY_MISMATCH', CaseStatus: 'conflict' }
    return { CaseStatus: 'ready', CaseFolderId: id }
  }
  return { CaseStatus: 'ready' }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const names = ['target-root','case-relative-path','top-level-folder-name','pcloud-db','attestation-store',
      'operation','workspace-id','expected-source-folder-id','value-loss-path','value-loss-folder-id',
      'value-loss-account-id','value-loss-sync-root','value-loss-archive-file']
    const { values } = parseArgs({ options: Object.fromEntries(names.map(name => [name, { type: 'string' }])) })
    const result = await checkLocal(JSON.parse(await readFile(values['pcloud-db'], 'utf8')), values)
    console.log(JSON.stringify(result))
    if (result.CaseStatus !== 'ready') process.exitCode = 1
  } catch {
    console.log('{"CaseStatus":"unknown"}')
    process.exitCode = 1
  }
}
