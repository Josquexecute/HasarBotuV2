import { createHash, timingSafeEqual } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { caseFileAgentCommand, caseFileChunkBytes, type CaseFileAgentConnection } from '@hasarbotu/contracts'
import { CaseFilesError, createCaseFileOperations } from './case-files.js'
import type { AgentConfig } from './config.js'
import { checkCaseFreshness } from './freshness-gate-client.js'
import { matchesCaseFolder } from './folder-identity.js'

const maxCommandBytes = 1024 * 1024

async function body(request: IncomingMessage, limit: number) {
  const chunks: Buffer[] = []
  let size = 0
  const declared = Number(request.headers['content-length'])
  if (!Number.isSafeInteger(declared) || declared < 0 || declared > limit) throw new CaseFilesError(413, 'invalid_length')
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) throw new CaseFilesError(413, 'invalid_length')
    chunks.push(chunk)
  }
  if (size !== declared) throw new CaseFilesError(400, 'invalid_length')
  return Buffer.concat(chunks, size)
}

function json(reply: ServerResponse, status: number, result: object) {
  reply.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  reply.end(JSON.stringify(result))
}

export async function startCaseFileServer(config: AgentConfig, connection: CaseFileAgentConnection) {
  if (!config.freshnessGate) throw new Error('The case file server requires the File Agent freshness gate')
  const stage = await mkdtemp(join(tmpdir(), 'hb-case-files-'))
  const operations = createCaseFileOperations(config.roots, stage, async (root, path, destination) =>
    (await checkCaseFreshness(config.freshnessGate, root, path, destination ? { operation: 'file_destination' } : {})).ready,
  (root, location) => matchesCaseFolder(root, location.folder, location.folderIdentity, config.freshnessGate))
  const secret = Buffer.from(connection.secret)
  let active = 0
  const server = createServer({ requestTimeout: 125_000 }, (request, reply) => {
    const supplied = Buffer.from(typeof request.headers.authorization === 'string' ? request.headers.authorization.slice(7) : '')
    if (request.headers.host !== `127.0.0.1:${connection.port}` || request.headers['x-hb-office'] !== connection.organizationId
      || typeof request.headers.authorization !== 'string' || !request.headers.authorization.startsWith('Bearer ')
      || supplied.length !== secret.length || !timingSafeEqual(supplied, secret)) {
      return json(reply, 403, { code: 'forbidden' })
    }
    if (request.method !== 'POST' || request.url !== '/case-files') return json(reply, 404, { code: 'not_found' })
    if (active >= 8) return json(reply, 429, { code: 'storage_busy' })
    active++
    const cancel = new AbortController()
    reply.once('close', () => { if (!reply.writableFinished) cancel.abort() })
    void (async () => {
      const binary = request.headers['content-type'] === 'application/octet-stream'
      const header = request.headers['x-hb-case-file-command']
      const value = binary && typeof header === 'string'
        ? Buffer.from(header, 'base64url').toString('utf8') : (await body(request, maxCommandBytes)).toString('utf8')
      let requestData: unknown
      try { requestData = JSON.parse(value) } catch { throw new CaseFilesError(400, 'invalid_command') }
      const parsed = caseFileAgentCommand.safeParse(requestData)
      if (!parsed.success || binary !== (parsed.data.action === 'chunk')) throw new CaseFilesError(400, 'invalid_command')
      const command = parsed.data
      const { location, path, action } = command
      if (action === 'list') return json(reply, 200, await operations.list(location, path))
      if (action === 'preview') return json(reply, 200, await operations.preview(location, path, command.page))
      if (action === 'copy') return json(reply, 200, await operations.copy(location, path, command.source, command.names, cancel.signal))
      if (action === 'chunk') return json(reply, 200, await operations.upload(location, path, command.upload, command.offset, await body(request, caseFileChunkBytes)))
      if (action === 'finish') return json(reply, 200, await operations.finish(location, path, command.upload, cancel.signal))
      const { handle, info } = await operations.download(location, path)
      try {
        const etag = '"' + createHash('sha256').update([info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':')).digest('hex') + '"'
        const range = !request.headers['if-range'] || request.headers['if-range'] === etag ? request.headers.range : undefined
        const matched = typeof range === 'string' ? /^bytes=(\d+)-(\d*)$/u.exec(range) : null
        const start = matched ? Number(matched[1]) : 0
        const end = matched && matched[2] ? Math.min(Number(matched[2]), info.size - 1) : info.size - 1
        if (range && (!matched || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end)) {
          reply.writeHead(416, { 'content-range': `bytes */${info.size}`, 'cache-control': 'no-store' })
          return reply.end()
        }
        reply.writeHead(matched ? 206 : 200, {
          'content-type': 'application/octet-stream', 'content-length': Math.max(0, end - start + 1), 'accept-ranges': 'bytes', etag,
          'cache-control': 'no-store', ...(matched ? { 'content-range': `bytes ${start}-${end}/${info.size}` } : {}),
        })
        if (!info.size) return reply.end()
        await pipeline(handle.createReadStream({ start, end, autoClose: false }), reply)
      } finally { await handle.close() }
    })().catch((error: unknown) => {
      if (reply.destroyed) return
      if (reply.headersSent) { reply.destroy(); return }
      if (error instanceof CaseFilesError) return json(reply, error.status, { code: error.code })
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return json(reply, 404, { code: 'entry_not_found' })
      json(reply, 503, { code: 'storage_unavailable' })
    }).finally(() => { active-- })
  })
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(connection.port, '127.0.0.1', resolve)
    })
  } catch (error) { await rm(stage, { recursive: true, force: true }); throw error }
  const expiry = setInterval(() => { void operations.removeExpired().catch(() => console.error('Case file transfer cleanup failed')) }, 60_000)
  expiry.unref()
  return async () => {
    clearInterval(expiry)
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections() })
    await rm(stage, { recursive: true, force: true })
  }
}
