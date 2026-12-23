import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { casePlateCorrectionCommandSchema, folderRecoveryQuerySchema, folderManagementQuerySchema, folderManagementDecisionSchema, idSchema } from '@hasarbotu/contracts'
import { createAuthStore } from '../auth/store.js'
import { requireAnyRole, sendForbidden } from '../auth/guard.js'
import { hasPermission } from '../auth/permissions.js'
import { failureBody } from '../errors/failure.js'
import { listFolderRecovery, requestFolderCheck } from './folder-recovery-store.js'
import { readFolderAlerts } from './folder-alerts.js'
import { decideFolderManagement, getCasePlateCorrection, listFolderManagement } from './folder-management-store.js'
import { CASE_WRITE_ROLES } from './write-routes.js'

export function registerFolderRecoveryRoutes(app: FastifyInstance, { pool }: { pool: pg.Pool }) {
  const auth = createAuthStore(pool)
  app.get<{ Params: { caseId: string } }>('/api/v1/cases/:caseId/plate-correction', async (request, reply) => {
    const session = await requireAnyRole(auth, request, reply, CASE_WRITE_ROLES)
    if (!session) return
    if (!hasPermission(session.user, 'case_write')) return sendForbidden(reply, String(request.id))
    const caseId = idSchema.safeParse(request.params.caseId)
    if (!caseId.success) return reply.code(400).send(failureBody('validation_error', 'Geçerli bir dosya gerekli.', String(request.id)))
    const creatorId = session.user.roles.includes('admin') ? null : session.user.id
    return reply.send(await getCasePlateCorrection(pool, session.user.organizationId, caseId.data, creatorId))
  })
  app.post<{ Params: { caseId: string } }>('/api/v1/cases/:caseId/plate-correction', async (request, reply) => {
    const session = await requireAnyRole(auth, request, reply, CASE_WRITE_ROLES)
    if (!session) return
    const input = casePlateCorrectionCommandSchema.safeParse(request.body)
    const caseId = idSchema.safeParse(request.params.caseId)
    if (!input.success || !caseId.success) return reply.code(400).send(failureBody('validation_error', 'Geçerli plaka, güncel kayıt ve açıklama gerekli.', String(request.id)))
    const { expectedVersion, expectedLocationVersion, explanation } = input.data
    const fields = { expectedVersion, expectedLocationVersion, explanation, reason: 'wrong_link' as const }
    const result = await decideFolderManagement(pool, { organizationId: session.user.organizationId, actorUserId: session.user.id, requestId: String(request.id) },
      caseId.data, input.data.action === 'correct_plate'
        ? { ...fields, action: 'correct_plate', correctedPlate: input.data.correctedPlate, renameFolder: true }
        : { ...fields, action: 'dispute' }, { creatorOnly: !session.user.roles.includes('admin') })
    if (result === 'not_found') return reply.code(404).send(failureBody('not_found', 'Plaka düzeltme için kayıt bulunamadı.', String(request.id)))
    if (result !== 'ok') return reply.code(409).send(failureBody('conflict', result === 'plate_owner' ? 'Bu plaka başka bir ofis kaydında veya bekleyen düzeltmede var.'
      : result === 'active' ? 'Devam eden plaka, klasör veya fotoğraf işlemi var.' : 'Dosya değişmiş olabilir. Güncel kayıt ve klasör durumunu kontrol edin.', String(request.id)))
    return reply.code(204).send()
  })
  app.get<{ Querystring: { includeState?: string } }>('/api/v1/administration/folder-alerts', async (request, reply) => {
    const session = await requireAnyRole(auth, request, reply, ['admin'])
    if (!session) return
    reply.header('Cache-Control', 'no-store')
    const alerts = await readFolderAlerts(pool, session.user.organizationId)
    // Older desktop versions strictly validate each item and reject unknown fields.
    if (request.query.includeState !== '1') for (const item of alerts.items) delete item.lifecycleStatus
    return alerts
  })
  app.get('/api/v1/administration/folder-management', async (request, reply) => {
    const session = await requireAnyRole(auth, request, reply, ['admin'])
    if (!session) return
    const input = folderManagementQuerySchema.safeParse(request.query)
    if (!input.success) return reply.code(400).send(failureBody('validation_error', 'Geçerli bir plaka girin.', String(request.id)))
    return listFolderManagement(pool, session.user.organizationId, input.data.search ?? '', input.data.includeRemoved === 'true', input.data.archiveAudit === 'true', input.data.after, request.headers['x-hasarbotu-plate-correction'] === '1')
  })
  // This administration route deliberately accepts archived records. Daily case routes keep their archive guard.
  app.post<{ Params: { recordId: string } }>('/api/v1/administration/folder-management/:recordId/decision', async (request, reply) => {
    const session = await requireAnyRole(auth, request, reply, ['admin'])
    if (!session) return
    const input = folderManagementDecisionSchema.safeParse(request.body)
    const caseId = idSchema.safeParse(request.params.recordId)
    if (!input.success || !caseId.success) return reply.code(400).send(failureBody('validation_error', 'İşlem, güncel kayıt sürümü ve en az üç karakterlik açıklama gerekli.', String(request.id)))
    const result = await decideFolderManagement(pool, { organizationId: session.user.organizationId, actorUserId: session.user.id, requestId: String(request.id) }, caseId.data, input.data)
    if (result === 'not_found') return reply.code(404).send(failureBody('not_found', 'Kayıt bulunamadı.', String(request.id)))
    if (result !== 'ok') return reply.code(409).send(failureBody('conflict', result === 'changed' ? 'Kayıt değişti. Bul ile güncelleyip tekrar deneyin.'
      : result === 'active' ? 'Devam eden plaka, klasör veya fotoğraf işlemi var. Tamamlandıktan sonra tekrar deneyin.'
        : result === 'plate_owner' ? 'Doğru plaka başka bir ofis kaydında var. Klasör Bağlantıları ekranında bu plakayı arayıp dosya numaralarını karşılaştırın.'
          : 'Bu işlem kaydın güncel durumuna uygun değil. Listeyi yenileyin.', String(request.id)))
    return reply.code(204).send()
  })
  app.get('/api/v1/administration/folder-recovery', async (request, reply) => {
    const session = await requireAnyRole(auth, request, reply, ['admin'])
    if (!session) return
    const input = folderRecoveryQuerySchema.safeParse(request.query)
    if (!input.success) return reply.code(400).send(failureBody('validation_error', 'Plaka girin.', String(request.id)))
    return listFolderRecovery(pool, session.user.organizationId, input.data.search)
  })
  app.post('/api/v1/administration/folder-recovery/check', async (request, reply) => {
    const session = await requireAnyRole(auth, request, reply, ['admin'])
    if (!session) return
    if (request.body !== undefined && (request.body === null || typeof request.body !== 'object' || Array.isArray(request.body) || Object.keys(request.body).length)) {
      return reply.code(400).send(failureBody('validation_error', 'Bu işlem dosya veya klasör seçimi kabul etmez.', String(request.id)))
    }
    return reply.code(202).send(await requestFolderCheck(pool, {
      organizationId: session.user.organizationId, actorUserId: session.user.id, requestId: String(request.id),
    }))
  })
}
