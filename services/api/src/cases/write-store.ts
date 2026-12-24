import { createHash } from 'node:crypto'
import { summarizeChange } from '../audit/redact.js'
import type pg from 'pg'
import type { CaseCreateRequest, CaseUpdateRequest, CaseListItem } from '@hasarbotu/contracts'
import { parsePlateNumber, plateSearchKey, eksistKey, INSURER_NUMBERING_YEAR } from '@hasarbotu/domain'
import { eksistCaseDataSchema } from '@hasarbotu/contracts'
import { uuidv7 } from '@hasarbotu/database'
import { rowToDto, SELECT_FIELDS, toLocalDateString, type CaseRow } from './store.js'
import { createAuditService } from '../audit/service.js'
import { loadServiceProfile } from '../service-agreements/service.js'
import { requireCaseType } from './classification.js'
import { hasPendingPlateCorrection, lockPlateTarget } from './folder-management-store.js'
import { saveServiceContact, selectServiceContact, withServiceContacts } from './service-contact.js'
import { createCaseVehicleProfileStore } from '../case-vehicle-profile/store.js'
import { officeDate, reserveOfficeNumber } from './office-number.js'

/**
 * Cases yazma katmani (Paket 09) — kritik islem modeli:
 * dogrula -> tek transaction icinde uygula (ofis numarasi + kayit + audit +
 * idempotency) -> dogrulanmis DTO dondur. 2027 itibariyla yillik sayac
 * sigorta sirketine ozgudur. Basarisiz transaction sayaci tuketmez.
 */

export class ReferenceCheckError extends Error {
  readonly field: string
  readonly code: string

  constructor(field: string, code = 'unknown_reference') {
    super(`invalid input: ${field}`)
    this.name = 'ReferenceCheckError'
    this.field = field
    this.code = code
  }
}

export type UpdateOutcome =
  | { readonly kind: 'ok'; readonly item: CaseListItem }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'version_conflict' }
  | { readonly kind: 'case_closed' }

export interface IdempotentRecord {
  readonly requestHash: string
  readonly responseStatus: number
  readonly responseBody: unknown
}

export function hashRequestBody(body: unknown): string {
  return createHash('sha256').update(JSON.stringify(body)).digest('hex')
}

interface ActorContext {
  readonly organizationId: string
  readonly actorUserId: string
  readonly requestId: string
}

const REFERENCE_CHECKS: readonly { field: string; sql: string }[] = [
  { field: 'responsibleUserId', sql: "SELECT status = 'active' AS allowed FROM users WHERE id::text = $1 AND organization_id = $2" },
  {
    field: 'expertUserId',
    sql: `SELECT u.status = 'active' AND EXISTS (
      SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
      WHERE ur.user_id = u.id AND r.code = 'expert'
    ) AS allowed FROM users u WHERE u.id::text = $1 AND u.organization_id = $2`,
  },
  { field: 'serviceId', sql: 'SELECT is_active AS allowed FROM service_centers WHERE id::text = $1 AND organization_id = $2' },
  { field: 'insurerId', sql: 'SELECT is_active AS allowed FROM insurers WHERE id::text = $1 AND organization_id = $2' },
]

async function assertReferences(
  client: pg.PoolClient,
  organizationId: string,
  input: Readonly<Record<string, unknown>>,
): Promise<void> {
  for (const check of REFERENCE_CHECKS) {
    const value = input[check.field]
    if (typeof value !== 'string') continue
    const result = await client.query(check.sql, [value, organizationId])
    if (result.rowCount === 0) throw new ReferenceCheckError(check.field)
    if ((result.rows[0] as { allowed: boolean }).allowed !== true) {
      throw new ReferenceCheckError(check.field, 'inactive_or_ineligible_reference')
    }
  }
}

function assertDateOrder(lossDate: string | null | undefined, notificationDate: string | null | undefined): void {
  if (lossDate !== null && lossDate !== undefined && notificationDate !== null && notificationDate !== undefined && notificationDate < lossDate) {
    throw new ReferenceCheckError('notificationDate', 'notification_before_loss_date')
  }
}

export function createCasesWriteStore(pool: pg.Pool) {
  const audit = createAuditService()
  return {
    async findIdempotent(
      organizationId: string,
      scope: string,
      key: string,
    ): Promise<IdempotentRecord | undefined> {
      const result = await pool.query(
        'SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE organization_id = $1 AND scope = $2 AND idem_key = $3',
        [organizationId, scope, key],
      )
      const row = result.rows[0] as
        | { request_hash: string; response_status: number; response_body: unknown }
        | undefined
      if (row === undefined) return undefined
      return {
        requestHash: row.request_hash,
        responseStatus: row.response_status,
        responseBody: row.response_body,
      }
    },

    /**
     * Dosya olusturma: referans kontrolu, ofis numarasi atamasi, kayit, audit
     * ve idempotency kaydi TEK transaction icindedir. Idempotency yarisinda
     * (ayni anahtar es zamanli) unique ihlali yakalanir ve `null` doner;
     * cagiran saklanan yaniti yeniden okur.
     */
    async createCase(
      actor: ActorContext,
      input: CaseCreateRequest,
      idempotency: { scope: string; key: string; requestHash: string; buildResponse: (item: CaseListItem) => unknown },
      workspace?: {
        rootKey: string
        prepareSource(client: pg.PoolClient): Promise<Pick<CaseCreateRequest, 'insurerId' | 'expertUserId' | 'serviceId' | 'notificationFormNumber'>>
        onCreated(client: pg.PoolClient, caseId: string): Promise<void>
      },
    ): Promise<CaseListItem | null> {
      const plateResult = parsePlateNumber(input.plate)
      if (!plateResult.ok) throw new ReferenceCheckError('plate')
      const plate = plateResult.value
      const normalized = plateSearchKey(plate)
      const caseId = uuidv7()
      assertDateOrder(input.lossDate, input.notificationDate)

      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        // Workspace creation and automatic registration acquire root ownership before the shared office counter.
        if (workspace) await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`folder-registration:${actor.organizationId}:${workspace.rootKey}`])
        await lockPlateTarget(client, actor.organizationId, normalized)
        if (await hasPendingPlateCorrection(client, actor.organizationId, normalized)) {
          throw new ReferenceCheckError('plate', 'plate_correction_pending')
        }
        const today = await officeDate(client)
        const year = Number(today.slice(0, 4))
        input = { ...input, ...await workspace?.prepareSource(client), followUpDate: today }
        if (input.serviceDetails) input = { ...input, serviceId: (await selectServiceContact(client, actor.organizationId, input.serviceDetails, input.serviceId)) ?? undefined }
        await assertReferences(client, actor.organizationId, input)

        const { sequence, officeNumber } = await reserveOfficeNumber(client, actor.organizationId, year, input.insurerId ?? null)

        await client.query(
          `INSERT INTO cases (id, organization_id, office_year, office_sequence, office_number,
             case_type, workflow_stage, notification_form_number, insurer_claim_number,
             plate, plate_normalized, responsible_user_id, expert_user_id, service_center_id, insurer_id,
             follow_up_date, loss_date, notification_date, transmission)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
          [
            caseId,
            actor.organizationId,
            year,
            sequence,
            officeNumber,
            input.caseType,
            input.workflowStage,
            input.notificationFormNumber ?? null,
            input.insurerClaimNumber ?? null,
            plate,
            normalized,
            input.responsibleUserId ?? null,
            input.expertUserId ?? null,
            input.serviceId ?? null,
            input.insurerId ?? null,
            input.followUpDate ?? null,
            input.lossDate ?? null,
            input.notificationDate ?? null,
            input.transmission ?? 'unknown',
          ],
        )
        if (input.followUpDate !== undefined) {
          await client.query(
            `INSERT INTO case_follow_up_history
               (id,organization_id,case_id,previous_follow_up_date,new_follow_up_date,source,case_version,actor_user_id)
             VALUES ($1,$2,$3,NULL,$4,'case_create',1,$5)`,
            [uuidv7(), actor.organizationId, caseId, input.followUpDate, actor.actorUserId],
          )
        }

        const row = await client.query(`SELECT ${SELECT_FIELDS} FROM cases WHERE id = $1`, [caseId])
        const createdRow = row.rows[0] as CaseRow
        const serviceProfile = createdRow.service_center_id === null ? null : await loadServiceProfile(client, actor.organizationId, {
          serviceId: createdRow.service_center_id,
          insurerId: createdRow.insurer_id,
          evaluationDate: createdRow.loss_date === null ? null : toLocalDateString(createdRow.loss_date),
          dateSource: 'loss_date',
          operation: 'closure_documents',
        })
        if (input.serviceDetails) await saveServiceContact(client, actor.organizationId, caseId, actor.actorUserId, input.serviceDetails)
        const baseItem = rowToDto(createdRow, serviceProfile)
        const item = input.serviceDetails ? (await withServiceContacts(client, actor.organizationId, [baseItem]))[0]! : baseItem

        await audit.record(client, {
          organizationId: actor.organizationId,
          actorUserId: actor.actorUserId,
          requestId: actor.requestId,
          action: 'case.created',
          entityType: 'case',
          entityId: caseId,
          details: {
            officeCaseNumber: officeNumber,
            insurerId: createdRow.insurer_id,
            transmission: input.transmission ?? 'unknown',
            caseType: input.caseType,
            serviceDetailsPresent: input.serviceDetails !== undefined,
            assignedReferenceFields: ['responsibleUserId', 'expertUserId', 'serviceId', 'insurerId'].filter(
              (field) => (input as Record<string, unknown>)[field] !== undefined,
            ),
            dateFieldsPresent: ['followUpDate', 'lossDate', 'notificationDate'].filter(
              (field) => (input as Record<string, unknown>)[field] !== undefined,
            ),
            serviceEligibility: serviceProfile === null ? null : {
              serviceType: serviceProfile.serviceType,
              status: serviceProfile.agreement.status,
              agreementStatus: serviceProfile.agreement.agreementStatus,
              ruleVersion: serviceProfile.agreement.ruleVersion,
              matchedAgreementIds: serviceProfile.agreement.matchedAgreementIds,
            },
          },
        })
        await client.query(
          `INSERT INTO idempotency_keys (id, organization_id, scope, idem_key, request_hash, response_status, response_body, case_id)
           VALUES ($1, $2, $3, $4, $5, 201, $6::jsonb, $7)`,
          [
            uuidv7(),
            actor.organizationId,
            idempotency.scope,
            idempotency.key,
            idempotency.requestHash,
            JSON.stringify(idempotency.buildResponse(item)),
            caseId,
          ],
        )
        await workspace?.onCreated(client, caseId)
        await client.query('COMMIT')
        return item
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        const pgError = error as { code?: string; constraint?: string }
        if (pgError.code === '23505' && pgError.constraint === 'idempotency_keys_unique') {
          // Es zamanli ayni anahtar: transaction geri alindi, sayac tuketilmedi.
          return null
        }
        throw error
      } finally {
        client.release()
      }
    },

    /** Optimistic locking ile guvenli alan guncellemesi (PATCH semantigi). */
    async updateCase(
      actor: ActorContext,
      caseId: string,
      input: CaseUpdateRequest,
    ): Promise<UpdateOutcome> {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const current = await client.query(
          `SELECT ${SELECT_FIELDS}
           FROM cases WHERE id::text = $1 AND organization_id = $2 AND is_archived = false FOR UPDATE`,
          [caseId, actor.organizationId],
        )
        const existing = current.rows[0] as CaseRow | undefined
        if (existing === undefined) {
          await client.query('ROLLBACK')
          return { kind: 'not_found' }
        }
        const typeOnly = input.caseType !== undefined && Object.keys(input).every(key => key === 'caseType' || key === 'expectedVersion')
        // Historical classification corrections do not reopen or move the folder.
        if (existing.lifecycle_status !== 'open' && !typeOnly) {
          await client.query('ROLLBACK')
          return { kind: 'case_closed' }
        }
        if (existing.version !== input.expectedVersion) {
          await client.query('ROLLBACK')
          return { kind: 'version_conflict' }
        }

        if (input.workflowStage !== undefined) requireCaseType(input.caseType ?? existing.case_type)

        if (input.followUpDate !== undefined) throw new ReferenceCheckError('followUpDate', 'automatic_field_readonly')
        const imported = await client.query("SELECT id,reviewed_fields->'automatic' AS automatic FROM eksist_sources WHERE organization_id=$1 AND case_id=$2 AND reviewed_fields ? 'automatic' ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE", [actor.organizationId, caseId])
        let eksist = imported.rowCount ? eksistCaseDataSchema.parse(imported.rows[0].automatic) : undefined
        if (imported.rowCount) {
          for (const field of ['notificationFormNumber', 'expertUserId'] as const) {
            if (input[field] !== undefined) throw new ReferenceCheckError(field, 'eksist_source_readonly')
          }
          if (input.serviceId !== undefined) throw new ReferenceCheckError('serviceId', 'use_service_revision')
        }
        if (input.serviceRevision) {
          if (!eksist) throw new ReferenceCheckError('serviceRevision', 'eksist_source_required')
          input = { ...input, serviceId: await selectServiceContact(client, actor.organizationId, { name: input.serviceRevision.name }) }
          eksist = { ...eksist, serviceName: input.serviceRevision!.name, serviceRevised: true }
          await client.query("UPDATE eksist_sources SET reviewed_fields=jsonb_set(reviewed_fields,'{automatic}',$3::jsonb) WHERE organization_id=$1 AND case_id=$2 AND id=$4", [actor.organizationId, caseId, JSON.stringify(eksist), imported.rows[0].id])
        }
        if (input.serviceDetails !== undefined) {
          if (eksist && (!input.serviceDetails || eksistKey(input.serviceDetails.name) !== eksistKey(eksist.serviceName))) throw new ReferenceCheckError('serviceDetails.name', 'use_service_revision')
          input = { ...input, serviceId: input.serviceDetails ? await selectServiceContact(client, actor.organizationId, input.serviceDetails, input.serviceId, existing.service_center_id) : null }
        }
        await assertReferences(client, actor.organizationId, { ...input, serviceId: input.serviceId === existing.service_center_id ? undefined : input.serviceId })
        if (eksist && input.insurerId !== undefined) {
          if (input.insurerId === null) throw new ReferenceCheckError('insurerId', 'insurer_required')
          const insurer = (await client.query<{ name: string }>('SELECT name FROM insurers WHERE organization_id=$1 AND id=$2',[actor.organizationId,input.insurerId])).rows[0]!
          eksist = { ...eksist,insurerName: insurer.name }
          await client.query("UPDATE eksist_sources SET reviewed_fields=jsonb_set(reviewed_fields,'{automatic}',$3::jsonb) WHERE organization_id=$1 AND case_id=$2 AND id=$4",[actor.organizationId,caseId,JSON.stringify(eksist),imported.rows[0].id])
        }
        const currentLossDate = existing.loss_date === null ? null : toLocalDateString(existing.loss_date)
        const currentNotificationDate = existing.notification_date === null ? null : toLocalDateString(existing.notification_date)
        assertDateOrder(
          input.lossDate === undefined ? currentLossDate : input.lossDate,
          input.notificationDate === undefined ? currentNotificationDate : input.notificationDate,
        )

        const columnByField: Record<string, string> = {
          transmission: 'transmission',
          caseType: 'case_type',
          workflowStage: 'workflow_stage',
          followUpDate: 'follow_up_date',
          notificationFormNumber: 'notification_form_number',
          insurerClaimNumber: 'insurer_claim_number',
          responsibleUserId: 'responsible_user_id',
          expertUserId: 'expert_user_id',
          serviceId: 'service_center_id',
          insurerId: 'insurer_id',
          lossDate: 'loss_date',
          notificationDate: 'notification_date',
        }
        const sets: string[] = []
        const params: unknown[] = []
        const changedFields: string[] = [...(input.serviceRevision ? ['serviceRevision'] : []), ...(input.serviceDetails !== undefined ? ['serviceDetails'] : [])]
        for (const [field, column] of Object.entries(columnByField)) {
          const value = (input as Record<string, unknown>)[field]
          if (value === undefined) continue
          params.push(value)
          sets.push(`${column} = $${params.length}`)
          changedFields.push(field)
        }
        let numberChange
        if (existing.office_year >= INSURER_NUMBERING_YEAR && input.insurerId !== undefined && input.insurerId !== existing.insurer_id) {
          const { sequence, officeNumber } = await reserveOfficeNumber(client, actor.organizationId, existing.office_year, input.insurerId)
          params.push(sequence, officeNumber)
          sets.push(`office_sequence = $${params.length - 1}`, `office_number = $${params.length}`)
          changedFields.push('officeCaseNumber')
          const insurers = await client.query<{ id: string; name: string }>(
            'SELECT id, name FROM insurers WHERE organization_id=$1 AND id IN ($2, $3)',
            [actor.organizationId, existing.insurer_id, input.insurerId],
          )
          numberChange = {
            previousNumber: existing.office_number,
            previousInsurer: insurers.rows.find(row => row.id === existing.insurer_id)?.name ?? null,
            newNumber: officeNumber,
            newInsurer: insurers.rows.find(row => row.id === input.insurerId)?.name ?? null,
          }
        }
        params.push(caseId, actor.organizationId)
        const updated = await client.query(
          `UPDATE cases SET ${sets.join(', ')}, version = version + 1, updated_at = now()
           WHERE id::text = $${params.length - 1} AND organization_id = $${params.length}
           RETURNING ${SELECT_FIELDS}`,
          params,
        )
        const updatedRow = updated.rows[0] as CaseRow
        if (input.transmission !== undefined) {
          // Keep the immutable vehicle history and the editable case field consistent in one transaction.
          const profiles = createCaseVehicleProfileStore(pool)
          const currentProfile = await profiles.read({ organizationId: actor.organizationId, userId: actor.actorUserId }, caseId, true, client)
          if (currentProfile.current && currentProfile.current.transmission !== input.transmission) {
            const saved = currentProfile.current
            await profiles.save({ organizationId: actor.organizationId, userId: actor.actorUserId }, caseId, {
              fields: { brand: saved.brand, model: saved.model, modelYear: saved.modelYear, variant: saved.variant,
                vehicleClass: saved.vehicleClass, chassisPrefix: saved.chassisPrefix, engineCode: saved.engineCode,
                evidenceSource: saved.evidenceSource, evidenceReference: saved.evidenceReference, transmission: input.transmission },
              expectedVersion: currentProfile.version, reason: 'Dosya bilgileri üzerinden vites güncellendi',
            }, client)
          }
        }
        const serviceProfile = updatedRow.service_center_id === null ? null : await loadServiceProfile(client, actor.organizationId, {
          serviceId: updatedRow.service_center_id,
          insurerId: updatedRow.insurer_id,
          evaluationDate: updatedRow.loss_date === null ? null : toLocalDateString(updatedRow.loss_date),
          dateSource: 'loss_date',
          operation: 'closure_documents',
        })
        if (input.serviceDetails !== undefined || input.serviceId !== undefined || input.serviceRevision) await saveServiceContact(client, actor.organizationId, caseId, actor.actorUserId, input.serviceDetails)
        const baseItem = { ...rowToDto(updatedRow, serviceProfile), ...(eksist ? { eksist } : {}) }
        const item = input.serviceDetails !== undefined ? (await withServiceContacts(client, actor.organizationId, [baseItem]))[0]! : baseItem
        await audit.record(client, {
          organizationId: actor.organizationId,
          actorUserId: actor.actorUserId,
          requestId: actor.requestId,
          action: 'case.updated',
          entityType: 'case',
          entityId: item.id,
          details: {
            changedFields,
            numberChange,
            ...(() => {
              // Only operational metadata is retained; contact details, notes and document content stay out of audit.
              const safeFields = ['caseType', 'workflowStage', 'followUpDate', 'responsibleUserId', 'expertUserId', 'serviceId', 'insurerId', 'lossDate', 'notificationDate', 'transmission']
              const before: Record<string, unknown> = {}, after: Record<string, unknown> = {}
              for (const field of safeFields) {
                const column = columnByField[field] as keyof CaseRow | undefined
                if (!column || !changedFields.includes(field)) continue
                const oldValue = existing[column], newValue = updatedRow[column]
                before[field] = oldValue instanceof Date ? toLocalDateString(oldValue) : oldValue
                after[field] = newValue instanceof Date ? toLocalDateString(newValue) : newValue
              }
              const summary = summarizeChange(before, after)
              return { before: summary.before, after: summary.after }
            })(),
            ...(input.caseType === undefined ? {} : { previousCaseType: existing.case_type, caseType: input.caseType, assignmentKind: existing.case_type === null ? 'user_classification' : 'user_correction' }),
            fromVersion: input.expectedVersion,
            toVersion: item.version,
            serviceEligibility: serviceProfile === null ? null : {
              serviceType: serviceProfile.serviceType,
              status: serviceProfile.agreement.status,
              agreementStatus: serviceProfile.agreement.agreementStatus,
              ruleVersion: serviceProfile.agreement.ruleVersion,
              matchedAgreementIds: serviceProfile.agreement.matchedAgreementIds,
            },
          },
        })
        await client.query('COMMIT')
        return { kind: 'ok', item }
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined)
        throw error
      } finally {
        client.release()
      }
    },
  }
}

export type CasesWriteStore = ReturnType<typeof createCasesWriteStore>
