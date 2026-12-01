import { z } from 'zod'
import { CASE_FOLDER_COPY_LIMIT } from './desktop-folder.js'
import { caseFolderIdentitySchema } from './folder-identity.js'

const device = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[0-9¹²³]|LPT[0-9¹²³])(?:\.|$)/iu
export const caseFileName = z.string().min(1).max(255).refine(name =>
  /^[^<>:"/\\|?*]+$/u.test(name) && !/[. ]$/u.test(name) && !device.test(name)
  && !name.toLowerCase().startsWith('.hb-transfer-') && !name.toLowerCase().startsWith('.hasarbotu')
  && [...name].every(character => character.charCodeAt(0) >= 32),
)
export const caseFilePath = z.array(caseFileName).max(64)
export const caseFileVersion = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
export const caseFileChunkBytes = 4 * 1024 * 1024
export const caseFileUploadBytes = 512 * 1024 * 1024
export const caseFileRoute = '/api/v1/cases/:caseId/documents/explorer'
export const caseFileCopy = z.strictObject({
  version: caseFileVersion, path: caseFilePath, source: caseFilePath,
  names: z.array(caseFileName).min(1).max(CASE_FOLDER_COPY_LIMIT),
})
export const caseFileUpload = z.strictObject({ id: z.uuid(), owner: z.uuid(), size: z.number().int().min(0).max(caseFileUploadBytes) })
export type CaseFileUpload = z.infer<typeof caseFileUpload>
export const caseFileLocation = z.strictObject({ root: z.string().min(1).max(120), folder: z.string().min(1).max(1024), version: caseFileVersion, folderIdentity: caseFolderIdentitySchema.optional() })
export type CaseFileLocation = z.infer<typeof caseFileLocation>
export const caseFileAgentCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), location: caseFileLocation, path: caseFilePath }),
  z.strictObject({ action: z.literal('preview'), location: caseFileLocation, path: caseFilePath.min(1), page: caseFileVersion }),
  z.strictObject({ action: z.literal('download'), location: caseFileLocation, path: caseFilePath.min(1) }),
  z.strictObject({ action: z.literal('copy'), location: caseFileLocation, ...caseFileCopy.omit({ version: true }).shape }),
  z.strictObject({ action: z.literal('chunk'), location: caseFileLocation, path: caseFilePath.min(1), upload: caseFileUpload, offset: z.number().int().min(0).max(caseFileUploadBytes) }),
  z.strictObject({ action: z.literal('finish'), location: caseFileLocation, path: caseFilePath.min(1), upload: caseFileUpload }),
])
export type CaseFileAgentCommand = z.infer<typeof caseFileAgentCommand>

export type CaseFileAgentConnection = { port: number; secret: string; organizationId: string }
export function readCaseFileAgentConnection(env: Readonly<Record<string, string | undefined>>): CaseFileAgentConnection | undefined {
  const { HASARBOTU_CASE_FILES_PORT: port, HASARBOTU_CASE_FILES_SECRET: secret, HASARBOTU_CASE_FILES_ORGANIZATION_ID: organizationId } = env
  if (port === undefined && secret === undefined && organizationId === undefined) return
  if (!port || !/^\d{4,5}$/u.test(port) || Number(port) < 1024 || Number(port) > 65535
    || !secret || !/^[a-f0-9]{64}$/u.test(secret) || !organizationId || !z.uuid().safeParse(organizationId).success) {
    throw new Error('Invalid File Agent connection configuration')
  }
  return { port: Number(port), secret, organizationId: organizationId.toLowerCase() }
}
