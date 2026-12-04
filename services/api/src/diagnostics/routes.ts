import { createOfficeEvidenceLookup } from './office-evidence.js'
import { createWindowsHostLookup } from './windows-services.js'
import { createStableVersionLookup } from './stable.js'
import { sanitizeDiagnosticImage,storeDiagnosticImage } from './images.js'
import { createHash } from 'node:crypto'
import { cpus, freemem, totalmem, uptime } from 'node:os'
import { statfs } from 'node:fs/promises'
import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { z } from 'zod'
import { createAuthStore } from '../auth/store.js'
import { requireAnyRole, requireSession } from '../auth/guard.js'
import { createAuditService } from '../audit/service.js'
import { withTransaction } from '../db/executor.js'
import { failureBody } from '../errors/failure.js'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const clientProof = z.string().regex(/^[a-f0-9]{64}$/u)
const ownerCode = z.string().regex(/^[a-f0-9-]{36}:[a-f0-9-]{36}$/u)
const uuid = z.string().uuid()
const version = z.string().regex(/^\d{1,6}\.\d{1,6}\.\d{1,6}$/u)
const commit = z.string().regex(/^[a-f0-9]{40}$/u)
const source = z.enum(['main','renderer','ipc','api','manual'])
const category = z.enum(['crash','connection','update','workflow','other'])
const severity = z.enum(['normal','critical'])
const state = z.enum(['new','reviewing','fixed','verified','closed'])
const safeCode = z.string().regex(/^[a-z][a-z_.-]{0,39}$/iu)
const snapshot = z.strictObject({
  id: uuid,
  owner: ownerCode,
  proof: clientProof,
  computer: z.string().regex(/^[\p{L}\p{N}_.-]{1,63}$/u),
  os: z.enum(['win32','linux','darwin']),
  runningVersion: version,
  installedVersion: version.nullable(),
  commit: commit.nullable(),
  uptimeSeconds: z.number().int().nonnegative().max(31536000),
  updateState: safeCode.nullable(),
})
const frame = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,79}\.js:\d{1,8}:\d{1,8}$/u)
const event = z.strictObject({
  source,
  code: safeCode,
  frames: z.array(frame).max(8).optional(),
  httpStatus: z.number().int().min(100).max(599).optional(),
  requestId: z.string().regex(/^req-[a-z0-9]{1,24}$/u).optional(),
})
const report = z.strictObject({
  id: uuid,
  clientId: uuid,
  owner: ownerCode,
  proof: clientProof.optional(),
  category,
  description: z.string().trim().max(1000).default(''),
  screenshot: z.string().max(240000).optional(),
  screenshotApproved: z.literal(true).optional(),
  technical: z.strictObject({
    version: version.nullable(),
    commit: commit.nullable(),
    occurredAt: z.iso.datetime(),
    screen: safeCode,
    incident: event,
    events: z.array(event).max(16),
    memoryBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
    online: z.boolean(),
  }),
})

function cpuTotals() {
  return cpus().reduce((sum,cpu) => ({ idle: sum.idle+cpu.times.idle,total: sum.total+Object.values(cpu.times).reduce((total,time) => total+time,0) }),{ idle: 0,total: 0 })
}

function filterDescription(value: string) {
  return value
    .replace(/(?:https?:\/\/|[a-z]:[\\/]|\\\\|\/)[^\s]+/giu, '[adres]')
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu, '[e-posta]')
    .replace(/\b(?:bearer|password|parola|token|cookie|authorization)\b[^\r\n]*/giu, '[gizli]')
    .replace(/\b\d{2}\s*[a-z]{1,4}\s*\d{2,4}\b/giu, '[plaka]')
    .replace(/\+?\d(?:[\s().-]*\d){6,}/gu, '[numara]')
}

export function registerDiagnosticsRoutes(app: FastifyInstance, pool: pg.Pool) {
  const auth = createAuthStore(pool)
  const audit = createAuditService()
  const stableVersion = createStableVersionLookup()
  const windowsHostStatus = createWindowsHostLookup()
  const officeEvidence = createOfficeEvidenceLookup(process.env)
  const client = '/api/v1/diagnostics'
  const admin = '/api/v1/administration/diagnostics'
  const cleanup = setInterval(() => {
    const cleanupStatements = [
      'DELETE FROM diagnostic_images WHERE expires_at <= now()',
      `WITH expired AS (
        SELECT organization_id,id FROM diagnostic_reports WHERE created_at < now()-interval '90 days'
          AND (description <> '' OR technical ? 'events') ORDER BY created_at LIMIT 500
      ) UPDATE diagnostic_reports r SET description='',technical=(technical-'events'-'memoryBytes') #- '{incident,frames}'
        FROM expired e WHERE r.organization_id=e.organization_id AND r.id=e.id`,
    ]
    for (const text of cleanupStatements) void pool.query({ text,query_timeout: 5000 } as pg.QueryConfig).catch(() => undefined)
  },3600000)
  cleanup.unref()
  app.addHook('onClose',() => { clearInterval(cleanup) })
  const budgets = new Map<string, number>()
  let minute = 0
  let previousCpu = cpuTotals()
  void app.register(async routes => {
    routes.setErrorHandler((error, request, reply) => {
      if (error instanceof z.ZodError) return reply.code(400).send(failureBody('validation_error', 'Tanılama alanları geçersiz.', String(request.id)))
      throw error
    })
    for (const [role, prefix] of [['user',client],['admin',admin]] as const) {
      void routes.register(async scoped => {
        const sessions = new WeakMap<object, NonNullable<Awaited<ReturnType<typeof requireSession>>>>()
        scoped.addHook('preHandler', async (request, reply) => {
          const session = role === 'admin'
            ? await requireAnyRole(auth,request,reply,['admin'])
            : await requireSession(auth,request,reply)
          if (!session) return
          const current = Math.floor(Date.now()/60000)
          if (minute !== current) { budgets.clear(); minute = current }
          const key = session.user.id + request.routeOptions.url
          const used = budgets.get(key) ?? 0
          if (used >= 20 || (!budgets.has(key) && budgets.size >= 10000)) return reply.code(429).header('retry-after','60').send({ error: 'Tanılama istek sınırı aşıldı.' })
          budgets.set(key,used+1)
          sessions.set(request,session)
          reply.header('cache-control','no-store')
        })
        if (role === 'user') {
          scoped.post(prefix + '/heartbeat',{ bodyLimit: 2048 },async (request,reply) => {
            const { user } = sessions.get(request)!
            const { id,owner,proof,...data } = snapshot.parse(request.body)
            if (owner !== user.organizationId+':'+user.id) return reply.code(403).send(failureBody('forbidden','İstemci oturumu değişti.',String(request.id)))
            const result = await pool.query(`INSERT INTO diagnostic_clients (organization_id,id,user_id,snapshot,update_history,proof_hash)
              VALUES ($1,$2,$3,$4::jsonb,CASE WHEN $4::jsonb->>'updateState' IS NULL THEN '[]'::jsonb
                ELSE jsonb_build_array(jsonb_build_object('state',$4::jsonb->>'updateState','version',$4::jsonb->>'runningVersion','at',now())) END,$5)
              ON CONFLICT (organization_id,id) DO UPDATE
              SET user_id=EXCLUDED.user_id, snapshot=EXCLUDED.snapshot,last_seen=now(),
              update_history=CASE WHEN EXCLUDED.snapshot->>'updateState' IS NOT NULL
                AND (diagnostic_clients.snapshot->>'updateState',diagnostic_clients.snapshot->>'runningVersion')
                IS DISTINCT FROM (EXCLUDED.snapshot->>'updateState',EXCLUDED.snapshot->>'runningVersion')
                THEN jsonb_build_array(jsonb_build_object('state',EXCLUDED.snapshot->>'updateState','version',EXCLUDED.snapshot->>'runningVersion','at',now()))
                  || jsonb_path_query_array(diagnostic_clients.update_history,'$[0 to 18]')
                ELSE diagnostic_clients.update_history END
              WHERE diagnostic_clients.proof_hash=EXCLUDED.proof_hash`,[user.organizationId,id,user.id,data,digest(proof)])
            if (!result.rowCount) return reply.code(403).send(failureBody('forbidden','İstemci doğrulanamadı.',String(request.id)))
            return reply.code(204).send()
          })
          scoped.post(prefix + '/reports',{ bodyLimit: 250000 },async (request,reply) => {
            const { user } = sessions.get(request)!
            const data = report.parse(request.body)
            if (data.owner !== user.organizationId+':'+user.id) return reply.code(403).send(failureBody('forbidden','Bildirim bu oturuma ait değil.',String(request.id)))
            const png = data.screenshot ? await sanitizeDiagnosticImage(data.screenshot) : null
            if (data.screenshot !== undefined && (!png || data.screenshotApproved !== true || data.technical.incident.source !== 'manual')) {
              return reply.code(400).send(failureBody('validation_error','Ekran görüntüsü geçersiz veya boyut sınırını aşıyor.',String(request.id)))
            }
            const { source,code,httpStatus } = data.technical.incident
            const fingerprint = createHash('sha256').update(JSON.stringify([data.category,source,code,httpStatus,data.technical.screen,data.technical.incident.frames?.[0]])).digest('hex')
            const client = (await pool.query('SELECT proof_hash FROM diagnostic_clients WHERE organization_id=$1 AND id=$2',[user.organizationId,data.clientId])).rows[0]
            if (client && (!data.proof || client.proof_hash !== digest(data.proof))) {
              return reply.code(403).send(failureBody('forbidden','İstemci doğrulanamadı.',String(request.id)))
            }
            const result = await withTransaction(pool,async db => {
              const inserted = await db.query(`INSERT INTO diagnostic_reports
                (organization_id,id,user_id,client_id,fingerprint,category,severity,description,technical)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id,state`,
              [user.organizationId,data.id,user.id,data.clientId,fingerprint,data.category,data.category === 'crash' ? 'critical' : 'normal',filterDescription(data.description),data.technical])
              if (inserted.rows[0]) {
                await audit.record(db,{ organizationId: user.organizationId,actorUserId: user.id,requestId: String(request.id),action: 'diagnostics.report_created',entityType: 'diagnostic_report',entityId: data.id,details: {} })
                const screenshotSaved = png ? await storeDiagnosticImage(db,user.organizationId,data.id,png) : false
                return { ...inserted.rows[0],screenshotSaved }
              }
              return (await db.query('SELECT id,state,EXISTS (SELECT 1 FROM diagnostic_image_links l WHERE l.organization_id=r.organization_id AND l.report_id=r.id) AS "screenshotSaved" FROM diagnostic_reports r WHERE organization_id=$1 AND id=$2 AND user_id=$3',[user.organizationId,data.id,user.id])).rows[0]
            })
            return result ?? reply.code(409).send(failureBody('conflict','Takip numarası kullanılıyor.',String(request.id)))
          })
          scoped.get(prefix + '/reports',async request => {
            const { user } = sessions.get(request)!
            return { items: (await pool.query(`SELECT id,category,state,created_at AS "createdAt"
              FROM diagnostic_reports WHERE organization_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT 100`,[user.organizationId,user.id])).rows }
          })
          return
        }
        scoped.get(prefix + '/stable-version',async () => ({ version: await stableVersion() }))
        scoped.get(prefix + '/clients',async request => {
          const { user } = sessions.get(request)!
          return { items: (await pool.query(`SELECT c.id,c.snapshot,c.update_history AS "updateHistory",u.display_name AS username,c.first_seen AS "firstSeen",
            c.last_seen AS "lastSeen",c.last_seen > now()-interval '150 seconds' AS online,
            (SELECT count(*)::int FROM diagnostic_reports r WHERE r.organization_id=c.organization_id AND r.client_id=c.id) AS "reportCount"
            FROM diagnostic_clients c LEFT JOIN users u ON u.id=c.user_id AND u.organization_id=c.organization_id
            WHERE c.organization_id=$1 ORDER BY c.last_seen DESC LIMIT 250`,[user.organizationId])).rows }
        })
        scoped.get(prefix + '/reports',async request => {
          const { user } = sessions.get(request)!
          const filters = z.strictObject({ q: z.string().max(100).default(''),state: state.optional(),severity: severity.optional(),clientId: uuid.optional() }).parse(request.query)
          return { items: (await pool.query(`SELECT r.id,r.client_id AS "clientId",r.fingerprint,r.state,r.category,r.severity,
            r.technical->>'version' AS version,r.revision,r.created_at AS "createdAt",r.fix_commit AS "fixCommit",r.fix_version AS "fixVersion",
            (SELECT count(*)::int FROM diagnostic_reports d WHERE d.organization_id=r.organization_id AND d.fingerprint=r.fingerprint) AS occurrences
            FROM diagnostic_reports r WHERE organization_id=$1
            AND ($2::text IS NULL OR state=$2) AND ($3::text IS NULL OR severity=$3)
            AND ($4='' OR strpos(lower(description),lower($4))>0 OR strpos(id::text,lower($4))>0)
            AND ($5::uuid IS NULL OR client_id=$5)
            ORDER BY created_at DESC LIMIT 100`,[user.organizationId,filters.state ?? null,filters.severity ?? null,filters.q,filters.clientId ?? null])).rows }
        })
        scoped.get(prefix + '/reports/:id',async (request,reply) => {
          const { user } = sessions.get(request)!
          const { id } = z.object({ id: uuid }).parse(request.params)
          const { rows } = await pool.query(`SELECT id,client_id AS "clientId",fingerprint,state,category,severity,description,technical,revision,
            created_at AS "createdAt",fix_commit AS "fixCommit",fix_version AS "fixVersion",
            EXISTS (SELECT 1 FROM diagnostic_image_links l JOIN diagnostic_images i USING (organization_id,digest) WHERE l.organization_id=r.organization_id AND l.report_id=r.id AND i.expires_at > now()) AS "hasScreenshot"
            FROM diagnostic_reports r WHERE organization_id=$1 AND id=$2`,[user.organizationId,id])
          return rows[0] ?? reply.code(404).send(failureBody('not_found','Bildirim bulunamadı.',String(request.id)))
        })
        scoped.get(prefix + '/reports/:id/codex',async (request,reply) => {
          const { user } = sessions.get(request)!
          const { id } = z.object({ id: uuid }).parse(request.params)
          const { group } = z.strictObject({ group: z.enum(['yes','no']).default('no') }).parse(request.query)
          const selected = (await pool.query('SELECT fingerprint FROM diagnostic_reports WHERE organization_id=$1 AND id=$2',[user.organizationId,id])).rows[0]
          if (!selected) return reply.code(404).send(failureBody('not_found','Bildirim bulunamadı.',String(request.id)))
          const reports = (await pool.query(`SELECT id,category,severity,fingerprint,technical,state,
            fix_commit AS "fixCommit",fix_version AS "fixVersion",created_at AS "createdAt"
            FROM diagnostic_reports WHERE organization_id=$1
            AND (id=$2 OR ($3 AND fingerprint=$4)) ORDER BY (id=$2) DESC,created_at DESC LIMIT 30`,
          [user.organizationId,id,group === 'yes',selected.fingerprint])).rows
          await audit.record(pool,{ organizationId: user.organizationId,actorUserId: user.id,
            requestId: String(request.id),action: 'diagnostics.codex_exported',entityType: 'diagnostic_report',entityId: id,details: { group, count: reports.length } })
          return { schemaVersion: 1,selectedReport: id,fingerprint: selected.fingerprint,reports }
        })
        scoped.get(prefix + '/reports/:id/screenshot',async (request,reply) => {
          const { user } = sessions.get(request)!
          const { id } = z.object({ id: uuid }).parse(request.params)
          const { rows } = await pool.query(`SELECT i.png FROM diagnostic_image_links l
            JOIN diagnostic_images i USING (organization_id,digest)
            WHERE l.organization_id=$1 AND l.report_id=$2 AND i.expires_at > now()`,[user.organizationId,id])
          if (!rows[0]) return reply.code(404).send(failureBody('not_found','Ekran görüntüsü bulunamadı.',String(request.id)))
          await audit.record(pool,{ organizationId: user.organizationId,actorUserId: user.id,requestId: String(request.id),
            action: 'diagnostics.screenshot_viewed',entityType: 'diagnostic_report',entityId: id,details: {} })
          return reply.type('image/png').header('x-content-type-options','nosniff').send(rows[0].png as Buffer)
        })
        scoped.post(prefix + '/reports/:id',{ bodyLimit: 1024 },async (request,reply) => {
          const { user } = sessions.get(request)!
          const { id } = z.object({ id: uuid }).parse(request.params)
          const edit = z.strictObject({ expectedRevision: z.number().int().positive(),state,fixCommit: commit.nullable(),fixVersion: version.nullable() }).parse(request.body)
          const updated = await withTransaction(pool,async db => {
            const result = await db.query(`UPDATE diagnostic_reports SET state=$4,fix_commit=$5,fix_version=$6,revision=revision+1
              WHERE organization_id=$1 AND id=$2 AND revision=$3 RETURNING id`,[user.organizationId,id,edit.expectedRevision,edit.state,edit.fixCommit,edit.fixVersion])
            if (result.rowCount) await audit.record(db,{ organizationId: user.organizationId,actorUserId: user.id,requestId: String(request.id),action: 'diagnostics.report_updated',entityType: 'diagnostic_report',entityId: id,details: edit })
            return result.rowCount
          })
          return updated ? reply.code(204).send() : reply.code(409).send(failureBody('conflict','Bildirim değişmiş veya bulunamadı.',String(request.id)))
        })
        scoped.get(prefix + '/health',async request => {
          const { user } = sessions.get(request)!
          const currentCpu = cpuTotals()
          const elapsed = currentCpu.total-previousCpu.total
          const cpuPercent = elapsed > 0 ? Math.max(0,Math.min(100,Math.round(100*(1-(currentCpu.idle-previousCpu.idle)/elapsed)))) : null
          if (elapsed > 0) previousCpu = currentCpu
          const [postgres,fileAgent,disk,windowsHost,pCloud,backups] = await Promise.all([
            pool.query({ text: 'SHOW server_version', query_timeout: 1500 } as pg.QueryConfig)
              .then(result => result.rows[0]?.server_version ?? null).catch(() => null),
            pool.query({ text: 'SELECT max(last_seen_at) AS last_seen FROM agents WHERE organization_id=$1 AND status=\'active\'', values: [user.organizationId], query_timeout: 1500 } as pg.QueryConfig)
              .then(result => result.rows[0]?.last_seen ?? null).catch(() => null),
            statfs(process.cwd()).then(result => ({ totalBytes: result.bsize*result.blocks, freeBytes: result.bsize*result.bavail })).catch(() => null),
            windowsHostStatus(),
            officeEvidence.pCloud(),
            officeEvidence.backups(),
          ])
          return { api: 'ok',node: process.version,uptimeSeconds: uptime(),ram: { totalBytes: totalmem(),freeBytes: freemem() },
            cpuPercent,postgres,fileAgent,disk,windowsServices: windowsHost?.services ?? null,pCloud,backups,
            dailyBackup: windowsHost?.dailyBackup ?? null }
        })
      })
    }
  })
}
