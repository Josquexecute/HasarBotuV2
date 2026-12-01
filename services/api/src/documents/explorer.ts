import type { FastifyInstance, FastifyReply } from 'fastify'
import type pg from 'pg'
import { Readable } from 'node:stream'
import { z } from 'zod'
import {
  caseFileAgentCommand, caseFileChunkBytes, caseFileCopy, caseFilePath, caseFileRoute, caseFileUploadBytes, caseFileVersion, caseFolderIdentitySchema,
  type CaseFileAgentCommand, type CaseFileAgentConnection, type CaseFileLocation,
} from '@hasarbotu/contracts'
import { requireSession, sendForbidden } from '../auth/guard.js'
import { createAuthStore } from '../auth/store.js'
import { withTransaction, type Queryable } from '../db/executor.js'
import { caseFolderIdentitySql } from '../storage/folder-identity.js'

const paramsSchema = z.strictObject({ caseId: z.uuid() })
const pathQuery = z.string().default('[]').transform((raw, context) => {
  try { return JSON.parse(raw) as unknown }
  catch { context.addIssue({ code: 'custom', message: 'Invalid path' }); return z.NEVER }
}).pipe(caseFilePath)
const version = z.coerce.number().pipe(caseFileVersion)
const readQuery = z.strictObject({ path: pathQuery, version: version.optional(), page: version.optional() })
const uploadQuery = z.strictObject({
  path: pathQuery, version, id: z.uuid(), size: z.coerce.number().int().min(0).max(caseFileUploadBytes),
})
const chunkQuery = uploadQuery.extend({ offset: z.coerce.number().int().min(0).max(caseFileUploadBytes) })
const forwardedHeaders = ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag'] as const

class ExplorerError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code) }
}

async function locate(db: Queryable, organizationId: string, caseId: string, expected: number | undefined, write = false, lock = false): Promise<CaseFileLocation> {
  const row = (await db.query<CaseFileLocation & { lifecycle_status: string; busy: boolean; folder_identity: unknown }>(
    `SELECT l.storage_root_key AS root,l.relative_path AS folder,l.version,c.lifecycle_status,${caseFolderIdentitySql} AS folder_identity,
      (EXISTS(SELECT 1 FROM case_file_operations o WHERE o.organization_id=c.organization_id AND o.case_id=c.id AND o.status NOT IN ('ready','stale','cancelled'))
       OR EXISTS(SELECT 1 FROM case_lifecycle_operations o WHERE o.organization_id=c.organization_id AND o.case_id=c.id AND o.status NOT IN ('closed','reopened','blocked','failed','stale','cancelled'))
       OR EXISTS(SELECT 1 FROM case_workspace_provisionings o WHERE o.organization_id=c.organization_id AND o.case_id=c.id AND o.status NOT IN ('ready','failed','stale','cancelled'))) AS busy
    FROM cases c JOIN case_locations l ON l.organization_id=c.organization_id AND l.case_id=c.id
      JOIN storage_roots r ON r.organization_id=l.organization_id AND r.root_key=l.storage_root_key AND r.is_active
    WHERE c.organization_id=$1 AND c.id=$2 AND NOT c.is_archived AND l.verification_status='verified'
    ${lock ? 'FOR UPDATE OF c, l' : ''}`, [organizationId, caseId])).rows[0]
  if (!row) throw new ExplorerError(404, 'location_not_found')
  if (expected !== undefined && row.version !== expected) throw new ExplorerError(409, 'location_changed')
  if (write && row.lifecycle_status === 'closed') throw new ExplorerError(409, 'case_closed')
  if (row.busy) throw new ExplorerError(409, 'case_busy')
  const identity = caseFolderIdentitySchema.safeParse(row.folder_identity)
  if (!identity.success) throw new ExplorerError(409, 'folder_identity_required')
  return { root: row.root, folder: row.folder, version: row.version, folderIdentity: identity.data }
}

async function agentRequest(connection: CaseFileAgentConnection, input: CaseFileAgentCommand, bytes?: Buffer, range?: string, ifRange?: string) {
  const command = JSON.stringify(caseFileAgentCommand.parse(input))
  const header = bytes ? Buffer.from(command).toString('base64url') : undefined
  if (header && header.length > 13_000) throw new ExplorerError(400, 'invalid_path')
  try {
    return await fetch(`http://127.0.0.1:${connection.port}/case-files`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(input.action === 'download' ? 600_000 : 110_000),
      headers: {
        authorization: `Bearer ${connection.secret}`, 'x-hb-office': connection.organizationId,
        'content-type': bytes ? 'application/octet-stream' : 'application/json',
        ...(header ? { 'x-hb-case-file-command': header } : {}),
        ...(range ? { range } : {}), ...(ifRange ? { 'if-range': ifRange } : {}),
      },
      body: bytes ? new Uint8Array(bytes) : command,
    })
  } catch { throw new ExplorerError(503, 'storage_unavailable') }
}

function forward(reply: FastifyReply, response: Response, fileName?: string) {
  for (const header of forwardedHeaders) {
    const value = response.headers.get(header)
    if (value !== null) reply.header(header, value)
  }
  if (fileName && response.ok) {
    const encoded = encodeURIComponent(fileName).replace(/['()*]/gu, character => '%' + character.charCodeAt(0).toString(16).toUpperCase())
    reply.header('content-disposition', `attachment; filename*=UTF-8''${encoded}`)
  }
  return reply.code(response.status).send(response.body ? Readable.fromWeb(response.body) : undefined)
}

export function registerDocumentExplorer(app: FastifyInstance, pool: pg.Pool, connection: CaseFileAgentConnection | undefined) {
  const auth = createAuthStore(pool)
  app.register(async explorer => {
    explorer.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_request, body, done) => done(null, body))
    explorer.setErrorHandler((error, request, reply) => {
      if (error instanceof ExplorerError) return reply.code(error.status).send({ code: error.code })
      if (error instanceof z.ZodError) return reply.code(400).send({ code: 'validation_error' })
      if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode < 500) {
        return reply.code(error.statusCode).send({ code: 'invalid_request' })
      }
      request.log.error({ err: error }, 'Case document explorer failed')
      return reply.code(503).send({ code: 'storage_unavailable' })
    })
    explorer.addHook('onRequest', async (_request, reply) => {
      reply.header('cache-control', 'private, no-store').header('x-content-type-options', 'nosniff')
    })

    for (const action of ['list', 'preview', 'download'] as const) {
      const route = action === 'list' ? caseFileRoute : caseFileRoute + '/' + action
      explorer.get(route, { exposeHeadRoute: false }, async (request, reply) => {
        const session = await requireSession(auth, request, reply)
        if (!session) return
        if (!connection) throw new ExplorerError(503, 'storage_unavailable')
        if (connection.organizationId !== session.user.organizationId) return sendForbidden(reply, String(request.id))
        const { caseId } = paramsSchema.parse(request.params)
        const { path, version, page } = readQuery.parse(request.query)
        if ((path.length > 0 || action !== 'list') && !version || (action !== 'list' && path.length === 0)) throw new ExplorerError(400, 'invalid_path')
        const location = await locate(pool, session.user.organizationId, caseId, version)
        const command = action === 'preview' ? { action, location, path, page: page ?? 1 } : { action, location, path }
        const ifRange = request.headers['if-range']
        const result = action === 'download'
          ? await agentRequest(connection, command, undefined, request.headers.range, typeof ifRange === 'string' ? ifRange : undefined)
          : await agentRequest(connection, command)
        return forward(reply, result, action === 'download' ? path.at(-1) : undefined)
      })
    }

    for (const action of ['copy', 'chunk', 'finish'] as const) {
      const route = caseFileRoute + '/' + (action === 'copy' ? 'copy' : 'upload' + (action === 'finish' ? '/finish' : ''))
      explorer.route({
        method: action === 'chunk' ? 'PUT' : 'POST', url: route,
        bodyLimit: action === 'chunk' ? caseFileChunkBytes : 1024 * 1024,
        handler: async (request, reply) => {
          const session = await requireSession(auth, request, reply)
          if (!session) return
          if (!connection) throw new ExplorerError(503, 'storage_unavailable')
          const { organizationId, id: owner } = session.user
          if (connection.organizationId !== organizationId) return sendForbidden(reply, String(request.id))
          const { caseId } = paramsSchema.parse(request.params)
          const input = action === 'copy' ? caseFileCopy.parse(request.body)
            : action === 'chunk' ? chunkQuery.parse(request.query) : uploadQuery.parse(request.query)
          const { path, version } = input
          if (action !== 'copy' && !path.length) throw new ExplorerError(400, 'invalid_path')
          const respond = async (db: Queryable) => {
            const location = await locate(db, organizationId, caseId, version, true, action !== 'chunk')
            if (action === 'copy' && 'names' in input) return agentRequest(connection, { action, location, path, source: input.source, names: input.names })
            if (!('id' in input)) throw new ExplorerError(400, 'validation_error')
            const upload = { id: input.id, owner, size: input.size }
            if (action === 'chunk' && 'offset' in input && typeof input.offset === 'number' && Buffer.isBuffer(request.body)) {
              return agentRequest(connection, { action, location, path, upload, offset: input.offset }, request.body)
            }
            if (action === 'finish') return agentRequest(connection, { action, location, path, upload })
            throw new ExplorerError(400, 'invalid_request')
          }
          const result = action === 'chunk' ? await respond(pool) : await withTransaction(pool, respond)
          return forward(reply, result)
        },
      })
    }
  })
}
