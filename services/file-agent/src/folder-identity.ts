import { lstat, readFile, realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { workspaceMarkerName, workspaceMarkerSchema, type CaseFolderIdentity } from '@hasarbotu/contracts'
import { resolveUnderRoot } from './path-resolver.js'
import { checkCaseFreshness } from './freshness-gate-client.js'
import type { FreshnessGateConfig } from './config.js'

export async function checkCaseFolderIdentity(root: string, folder: string, identity: CaseFolderIdentity | undefined, freshness?: FreshnessGateConfig): Promise<'matched' | 'mismatch' | 'unproven'> {
  if (!identity) return 'unproven'
  try {
    const target = resolveUnderRoot(await realpath(root), folder)
    const directory = await lstat(target)
    if (!directory.isDirectory() || directory.isSymbolicLink() || relative(target, await realpath(target)) !== '') return 'unproven'
    if (identity.kind === 'pcloud') {
      const checked = await checkCaseFreshness(freshness, root, folder, { expectedSourceFolderId: identity.sourceFolderId })
      if (!checked.ready) return checked.reason === 'pcloud_folder_identity_mismatch' ? 'mismatch' : 'unproven'
      return checked.sourceFolderId === identity.sourceFolderId ? 'matched' : checked.sourceFolderId ? 'mismatch' : 'unproven'
    }
    const marker = join(target, workspaceMarkerName)
    const info = await lstat(marker)
    if (!info.isFile() || info.isSymbolicLink() || info.nlink > 1 || info.size > 512) return 'unproven'
    const value = workspaceMarkerSchema.safeParse(JSON.parse(await readFile(marker, 'utf8')))
    if (!value.success) return 'unproven'
    return value.data.workspaceId === identity.workspaceId ? 'matched' : 'mismatch'
  } catch { return 'unproven' }
}

export async function matchesCaseFolder(root: string, folder: string, identity: CaseFolderIdentity | undefined, freshness?: FreshnessGateConfig): Promise<boolean> {
  return await checkCaseFolderIdentity(root, folder, identity, freshness) === 'matched'
}
