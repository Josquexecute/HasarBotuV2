import { z } from 'zod'
import { idSchema, relativePathSchema } from '../../common/primitives.js'

export const workspaceMarkerName = '.hasarbotu-workspace.json'
export const pcloudFolderMarkerName = '.hasarbotu-pcloud-folder.json'
export const workspaceMarkerSchema = z.strictObject({
  schemaVersion: z.literal('hasarbotu-workspace/1'),
  workspaceId: idSchema,
})
const sourceFolderId = z.string().regex(/^[0-9]+$/).max(24)
export const pcloudFolderMarkerSchema = z.strictObject({
  schemaVersion: z.literal('hasarbotu-pcloud-folder/1'),
  registrationId: idSchema,
  sourceFolderId,
})

export const caseFolderIdentitySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('workspace'), workspaceId: idSchema }),
  z.strictObject({ kind: z.literal('pcloud'), sourceFolderId, registrationId: idSchema.optional() }),
])
export type CaseFolderIdentity = z.infer<typeof caseFolderIdentitySchema>
export const caseFolderGuardSchema = z.strictObject({ folder: relativePathSchema, identity: caseFolderIdentitySchema })

export function sameFolderIdentity(expected: CaseFolderIdentity, observed: CaseFolderIdentity): boolean {
  return expected.kind === 'workspace'
    ? observed.kind === 'workspace' && expected.workspaceId === observed.workspaceId
    : observed.kind === 'pcloud' && expected.sourceFolderId === observed.sourceFolderId
      && (expected.registrationId === undefined || expected.registrationId === observed.registrationId)
}
