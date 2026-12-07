import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type pg from 'pg'
import { uuidv7 } from '@hasarbotu/database'
import { valueLossApplicationResearchPackageSchema, type valueLossApplicationAcceptanceSchema, type valueLossApplicationMarketRequestSchema, type CaseResearchReportResult, type valueLossApplicationDocumentTypeUpdateSchema, type ValueLossApplication, type ValueLossApplicationCreate, type ValueLossApplicationQuery, type ValueLossCalculatorRequest, type ValueLossCalculatorResponse } from '@hasarbotu/contracts'
import type { z } from 'zod'
import { createAuditService } from '../audit/service.js'
import { withTransaction } from '../db/executor.js'

interface ApplicationRow {
  id: string
  external_reference: string | null
  status: ValueLossApplication['status']
  created_at: Date
  research_status?: ValueLossApplication['researchStatus']
  vehicle_status?: ValueLossApplication['vehicleStatus']
  damage_status?: ValueLossApplication['damageStatus']
  acceptance_status?: ValueLossApplication['acceptanceStatus']
}

const columns = 'id,external_reference,status,created_at'
const latestPackageOrder = 'ORDER BY created_at DESC,sha256 DESC LIMIT 1'
const latestVehicleOrder = 'ORDER BY confirmed_at DESC,report_sha256 DESC,entry_id,vehicle_index LIMIT 1'
const workflow = `
  COALESCE((SELECT p.details->>'researchStatus' FROM value_loss_application_packages p
    WHERE p.organization_id=a.organization_id AND p.application_id=a.id
    ${latestPackageOrder}),'pending') AS research_status,
  COALESCE((SELECT p.details->'decision'->>'status' FROM value_loss_application_packages p
    WHERE p.organization_id=a.organization_id AND p.application_id=a.id
    ${latestPackageOrder}),'pending') AS acceptance_status,
  COALESCE((SELECT CASE WHEN v.evidence->>'target'='technical_pilot' THEN 'technical-pilot' ELSE 'operator-confirmed' END
    FROM value_loss_application_vehicle_verifications v WHERE v.organization_id=a.organization_id AND v.application_id=a.id
    ${latestVehicleOrder}),'review') AS vehicle_status,
  CASE WHEN EXISTS (SELECT 1 FROM value_loss_application_damage_reviews d
    WHERE d.organization_id=a.organization_id AND d.application_id=a.id) THEN 'technical-review' ELSE 'review' END AS damage_status`
const createDigest = (input: ValueLossApplicationCreate) =>
  createHash('sha256').update(JSON.stringify([input.externalReference ?? null, input.folder ?? null])).digest('hex')
const toApplication = (row: ApplicationRow): ValueLossApplication => ({
  id: row.id,
  externalReference: row.external_reference,
  status: row.status,
  createdAt: row.created_at.toISOString(),
  researchStatus: row.research_status ?? 'pending',
  vehicleStatus: row.vehicle_status ?? 'review',
  damageStatus: row.damage_status ?? 'review',
  acceptanceStatus: row.acceptance_status ?? 'pending',
})

export function createValueLossApplicationStore(pool: pg.Pool) {
  const audit = createAuditService()
  type Actor = { organizationId: string; actorUserId: string; requestId: string }
  type Source = { root: string; path: string; kind: 'folder' | 'document'; modifiedAt: string | null; size: number | null }
  async function latestPackage(organizationId: string, applicationId: string, database: pg.Pool | pg.PoolClient = pool) {
    const row = (await database.query<{ details: unknown }>(
      `SELECT details FROM value_loss_application_packages WHERE organization_id=$1 AND application_id=$2 ${latestPackageOrder}`,
      [organizationId, applicationId],
    )).rows[0]
    return row ? valueLossApplicationResearchPackageSchema.parse(row.details) : null
  }
  function lockApplication(client: pg.PoolClient, organizationId: string, applicationId: string) {
    return client.query('SELECT id FROM value_loss_applications WHERE organization_id=$1 AND id=$2 FOR UPDATE', [organizationId, applicationId])
  }
  async function linkSource(actor: Actor, applicationId: string, entry: Source, transaction?: pg.PoolClient, expectedObservation?: string | null) {
      return withTransaction(pool, async client => {
        const key = [actor.organizationId, entry.root, entry.path, entry.kind]
        await client.query(
          `INSERT INTO value_loss_archive_entries (organization_id,root_key,relative_path,kind,id)
           VALUES ($1,$2,$3,$4,$5) ON CONFLICT (organization_id,root_key,relative_path,kind) DO NOTHING`,
          [...key, uuidv7()],
        )
        if (expectedObservation !== undefined) {
          // Serialize relinks of this archive entry before comparing pre-browse observations.
          const entryId = (await client.query<{ id: string }>(
            `SELECT id FROM value_loss_archive_entries WHERE organization_id=$1 AND root_key=$2 AND relative_path=$3 AND kind=$4 FOR UPDATE`, key,
          )).rows[0]!.id
          const current = (await client.query<{ id: string; modified_at: Date | null; size: string | null }>(
            `SELECT id,source_modified_at AS modified_at,source_size AS size
             FROM value_loss_application_source_observations
             WHERE organization_id=$1 AND application_id=$2 AND entry_id=$3
             ORDER BY observed_at DESC,id DESC LIMIT 1`, [actor.organizationId, applicationId, entryId],
          )).rows[0]
          if ((current?.id ?? null) !== expectedObservation) {
            return Boolean(current && (current.modified_at?.toISOString() ?? null) === entry.modifiedAt
              && (current.size === null ? null : Number(current.size)) === entry.size)
          }
        }
        const row = await client.query<{ entry_id: string }>(
          `INSERT INTO value_loss_application_sources
            (organization_id,application_id,entry_id,confirmed_by_user_id,source_modified_at,source_size)
           SELECT organization_id,$5,id,$6,$7,$8 FROM value_loss_archive_entries
           WHERE organization_id=$1 AND root_key=$2 AND relative_path=$3 AND kind=$4
           ON CONFLICT (organization_id,application_id,entry_id) DO UPDATE SET
             source_modified_at=excluded.source_modified_at,source_size=excluded.source_size,
             confirmed_by_user_id=excluded.confirmed_by_user_id,confirmed_at=clock_timestamp()
           WHERE value_loss_application_sources.source_modified_at IS DISTINCT FROM excluded.source_modified_at
              OR value_loss_application_sources.source_size IS DISTINCT FROM excluded.source_size
           RETURNING entry_id`,
          [...key, applicationId, actor.actorUserId, entry.modifiedAt, entry.size],
        )
        const linked = row.rows[0]
        if (linked) {
          await client.query(
            `INSERT INTO value_loss_application_source_observations
               (organization_id,application_id,entry_id,id,source_modified_at,source_size,confirmed_by_user_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [actor.organizationId, applicationId, linked.entry_id, uuidv7(), entry.modifiedAt, entry.size, actor.actorUserId],
          )
          await audit.record(client, { ...actor, action: 'value_loss_application.source_linked',
            entityType: 'value_loss_application', entityId: applicationId, details: { entryId: linked.entry_id, kind: entry.kind } })
        }
        return true
      }, transaction)
  }
  const latestObservation = `
    JOIN LATERAL (
      SELECT o.id FROM value_loss_application_source_observations o
      WHERE o.organization_id=s.organization_id AND o.application_id=s.application_id AND o.entry_id=s.entry_id
      ORDER BY o.observed_at DESC,o.id DESC LIMIT 1
    ) o ON true
    LEFT JOIN value_loss_application_document_types d
      ON d.organization_id=s.organization_id AND d.application_id=s.application_id AND d.entry_id=s.entry_id AND d.observation_id=o.id`
  return {
    latestPackage,
    async recordPowertrainResolution(actor: Actor, applicationId: string, binding: z.infer<typeof valueLossApplicationMarketRequestSchema>,
      sourceEntryId: string, resolution: NonNullable<CaseResearchReportResult['powertrainResolution']>) {
      await withTransaction(pool, async client => {
        const written = await client.query(
          `INSERT INTO value_loss_application_powertrain_resolutions
             (organization_id,application_id,entry_id,report_sha256,vehicle_index,record_name,source_entry_id,evidence)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
          [actor.organizationId, applicationId, binding.entryId, binding.reportSha256, binding.vehicleIndex, resolution.record, sourceEntryId, JSON.stringify(resolution)],
        )
        if (written.rowCount) await audit.record(client, { ...actor, action: 'value_loss_application.powertrain_resolved',
          entityType: 'value_loss_application', entityId: applicationId, details: { record: resolution.record } })
      })
    },
    async loadPowertrainResolution(organizationId: string, applicationId: string, binding: z.infer<typeof valueLossApplicationMarketRequestSchema>) {
      return (await pool.query<{ source_entry_id: string; evidence: unknown }>(
        `SELECT source_entry_id,evidence FROM value_loss_application_powertrain_resolutions
         WHERE organization_id=$1 AND application_id=$2 AND entry_id=$3 AND report_sha256=$4 AND vehicle_index=$5
         ORDER BY created_at DESC,record_name DESC LIMIT 1`,
        [organizationId, applicationId, binding.entryId, binding.reportSha256, binding.vehicleIndex],
      )).rows[0]
    },
    async recordDamageReview(actor: Actor, applicationId: string, binding: z.infer<typeof valueLossApplicationMarketRequestSchema>, name: string) {
      await withTransaction(pool, async client => {
        const written = await client.query(
          `INSERT INTO value_loss_application_damage_reviews
             (organization_id,application_id,entry_id,report_sha256,vehicle_index,record_name)
           VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
          [actor.organizationId, applicationId, binding.entryId, binding.reportSha256, binding.vehicleIndex, name],
        )
        if (written.rowCount) await audit.record(client, { ...actor, action: 'value_loss_application.damage_reviewed',
          entityType: 'value_loss_application', entityId: applicationId, details: { record: name } })
      })
    },
    async verifiedOutput(organizationId: string, applicationId: string) {
      return (await pool.query<{ workspace_id: string }>(
        `SELECT workspace_id FROM value_loss_application_outputs
         WHERE organization_id=$1 AND application_id=$2 AND verified_at IS NOT NULL`, [organizationId, applicationId],
      )).rows[0]?.workspace_id
    },
    async loadWorkspace(organizationId: string, applicationId: string) {
      const row = (await pool.query<{
        output: unknown; entry_id: string | null; report: unknown; resolution: unknown; damage_record: string | null
      }>(
        `SELECT (SELECT jsonb_build_object('workspaceId', o.workspace_id, 'relativePath', o.relative_path)
                  FROM value_loss_application_outputs o
                  WHERE o.organization_id=a.organization_id AND o.application_id=a.id AND o.verified_at IS NOT NULL) AS output,
                v.entry_id, v.evidence AS report,
                (SELECT p.evidence FROM value_loss_application_powertrain_resolutions p
                 WHERE (p.organization_id,p.application_id,p.entry_id,p.report_sha256,p.vehicle_index) =
                       (v.organization_id,v.application_id,v.entry_id,v.report_sha256,v.vehicle_index)
                 ORDER BY p.created_at DESC,p.record_name DESC LIMIT 1) AS resolution,
                (SELECT d.record_name FROM value_loss_application_damage_reviews d
                 WHERE (d.organization_id,d.application_id,d.entry_id,d.report_sha256,d.vehicle_index) =
                       (v.organization_id,v.application_id,v.entry_id,v.report_sha256,v.vehicle_index)
                 ORDER BY d.created_at DESC,d.record_name DESC LIMIT 1) AS damage_record
         FROM value_loss_applications a
         LEFT JOIN LATERAL (
           SELECT v.* FROM value_loss_application_vehicle_verifications v
           WHERE v.organization_id=a.organization_id AND v.application_id=a.id
           ${latestVehicleOrder}
         ) v ON true
         WHERE a.organization_id=$1 AND a.id=$2`, [organizationId, applicationId],
      )).rows[0]
      if (!row) return null
      return {
        output: row.output,
        vehicle: row.entry_id ? {
          entryId: row.entry_id, report: {
            ...(row.report as CaseResearchReportResult), ...(row.resolution ? { powertrainResolution: row.resolution } : {}),
          }, damageRecord: row.damage_record,
        } : null,
      }
    },
    async recordPackage(actor: Actor, applicationId: string, result: z.infer<typeof valueLossApplicationResearchPackageSchema>) {
      return withTransaction(pool, async client => {
        await lockApplication(client, actor.organizationId, applicationId)
        const written = await client.query(
          `INSERT INTO value_loss_application_packages (organization_id,application_id,sha256,details) VALUES ($1,$2,$3,$4)
           ON CONFLICT DO NOTHING`, [actor.organizationId, applicationId, result.sha256, JSON.stringify(result)],
        )
        if (written.rowCount) await audit.record(client, { ...actor, action: 'value_loss_application.package_written',
          entityType: 'value_loss_application', entityId: applicationId, details: { sha256: result.sha256, researchStatus: result.researchStatus } })
        else if (result.context) await client.query(
          `UPDATE value_loss_application_packages SET details=jsonb_set(details,'{context}',jsonb_set($4::jsonb,'{filedBy}',COALESCE((
             SELECT to_jsonb(e.actor_user_id) FROM audit_events e
             WHERE e.organization_id=$1 AND e.resource_id=($2::uuid)::text AND e.action='value_loss_application.package_written'
               AND e.details->>'sha256'=$3 AND e.actor_user_id IS NOT NULL
             ORDER BY e.occurred_at,e.id LIMIT 1
           ),$4::jsonb->'filedBy')))
           WHERE organization_id=$1 AND application_id=$2 AND sha256=$3 AND NOT (details ? 'context')`,
          [actor.organizationId, applicationId, result.sha256, JSON.stringify(result.context)],
        )
        return latestPackage(actor.organizationId, applicationId, client)
      })
    },
    async recordAcceptance(actor: Actor, applicationId: string, approval: z.infer<typeof valueLossApplicationAcceptanceSchema>) {
      return withTransaction(pool, async client => {
        await lockApplication(client, actor.organizationId, applicationId)
        const packed = await latestPackage(actor.organizationId, applicationId, client)
        if (!packed || packed.sha256 !== approval.packageSha256) return null
        if (packed.decision) {
          return packed.decision.approvedBy === approval.approvedBy && isDeepStrictEqual(packed.decision.decision, approval.decision)
            ? packed.decision : null
        }
        const basis = approval.decision.costSource
        const document = 'entryId' in basis ? basis : null
        const written = await client.query(
          `UPDATE value_loss_application_packages SET details=details || jsonb_build_object('acceptance','accepted','decision',$4::jsonb)
           WHERE organization_id=$1 AND application_id=$2 AND sha256=$3 AND ($5::uuid IS NULL OR $6=(
             SELECT id FROM value_loss_application_source_observations
             WHERE organization_id=$1 AND application_id=$2 AND entry_id=$5 ORDER BY observed_at DESC,id DESC LIMIT 1))`,
          [actor.organizationId, applicationId, approval.packageSha256, JSON.stringify(approval), document?.entryId ?? null, document?.observationId ?? null],
        )
        if (!written.rowCount) return null
        await audit.record(client, { ...actor, action: 'value_loss_application.accepted', entityType: 'value_loss_application',
          entityId: applicationId, details: { sha256: approval.packageSha256, reportSha256: approval.binding.reportSha256,
            damageRecord: approval.damageRecord, costSourceKind: 'kind' in basis ? basis.kind : 'document',
            ...(document && { costSourceSha256: document.sha256 }) } })
        return approval
      })
    },
    async previousCreate(organizationId: string, actorUserId: string, input: ValueLossApplicationCreate) {
      const previous = (await pool.query<ApplicationRow & { request_digest: string }>(
        `SELECT ${columns},request_digest FROM value_loss_applications
         WHERE organization_id=$1 AND created_by_user_id=$2 AND request_key=$3`,
        [organizationId, actorUserId, input.requestKey],
      )).rows[0]
      if (!previous) return undefined
      return previous.request_digest === createDigest(input) ? toApplication(previous) : null
    },
    async vehicleVerification(organizationId: string, applicationId: string, entryId: string, digest: string, index: number) {
      return (await pool.query<{ evidence: unknown }>(
        `SELECT evidence FROM value_loss_application_vehicle_verifications
         WHERE organization_id=$1 AND application_id=$2 AND entry_id=$3 AND report_sha256=$4 AND vehicle_index=$5`,
        [organizationId, applicationId, entryId, digest, index],
      )).rows[0]?.evidence
    },
    async listCases(organizationId: string, applicationId: string) {
      return (await pool.query<{ id: string; officeNumber: string }>(
        `SELECT c.id,c.office_number AS "officeNumber" FROM value_loss_application_cases l
         JOIN cases c ON c.organization_id=l.organization_id AND c.id=l.case_id AND NOT c.is_archived
         WHERE l.organization_id=$1 AND l.application_id=$2 ORDER BY c.office_number,c.id`, [organizationId, applicationId],
      )).rows
    },
    async linkCase(actor: Actor, applicationId: string, caseId: string) {
      return withTransaction(pool, async client => {
        const found = await client.query(
          'SELECT 1 FROM cases WHERE organization_id=$1 AND id=$2 AND NOT is_archived FOR SHARE', [actor.organizationId, caseId],
        )
        if (!found.rowCount) return false
        const written = await client.query(
          `INSERT INTO value_loss_application_cases (organization_id,application_id,case_id)
           VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [actor.organizationId, applicationId, caseId],
        )
        if (written.rowCount) await audit.record(client, { ...actor, action: 'value_loss_application.case_linked',
          entityType: 'value_loss_application', entityId: applicationId, details: { caseId } })
        return true
      })
    },
    async history(organizationId: string, applicationId: string) {
      return (await pool.query<{ id: string; action: string; occurredAt: Date }>(
        `SELECT id,action,occurred_at AS "occurredAt" FROM audit_events
         WHERE organization_id=$1 AND resource_type='value_loss_application' AND resource_id=$2
         ORDER BY occurred_at DESC,id DESC LIMIT 100`, [organizationId, applicationId],
      )).rows
    },
    async updateStatus(actor: Actor, applicationId: string, previous: ValueLossApplication['status'], status: ValueLossApplication['status']) {
      return withTransaction(pool, async client => {
        const row = (await client.query<ApplicationRow>(
          `SELECT ${columns},${workflow} FROM value_loss_applications a WHERE organization_id=$1 AND id=$2 FOR UPDATE`,
          [actor.organizationId, applicationId],
        )).rows[0]
        if (!row || row.status === status) return row ? toApplication(row) : null
        if (row.status !== previous) return 'conflict' as const
        await client.query('UPDATE value_loss_applications SET status=$3 WHERE organization_id=$1 AND id=$2', [actor.organizationId, applicationId, status])
        await audit.record(client, { ...actor, action: 'value_loss_application.status_changed',
          entityType: 'value_loss_application', entityId: applicationId, details: { previous, status } })
        return toApplication({ ...row, status })
      })
    },
    async reserveOutput(organizationId: string, applicationId: string) {
      return withTransaction(pool, async client => {
        await client.query(
          `INSERT INTO value_loss_application_outputs (organization_id,application_id,workspace_id,relative_path)
           VALUES ($1,$2,$3,$4) ON CONFLICT (organization_id,application_id) DO NOTHING`,
          [organizationId, applicationId, uuidv7(), 'application-' + applicationId],
        )
        return (await client.query<{ workspaceId: string; relativePath: string }>(
          `SELECT workspace_id AS "workspaceId",relative_path AS "relativePath" FROM value_loss_application_outputs
           WHERE organization_id=$1 AND application_id=$2`, [organizationId, applicationId],
        )).rows[0]!
      })
    },
    async recordOutput(actor: Actor, applicationId: string, workspaceId: string) {
      await withTransaction(pool, async client => {
        const result = await client.query(
          `UPDATE value_loss_application_outputs SET verified_at=clock_timestamp()
           WHERE organization_id=$1 AND application_id=$2 AND workspace_id=$3 AND verified_at IS NULL`,
          [actor.organizationId, applicationId, workspaceId],
        )
        if (result.rowCount) await audit.record(client, { ...actor, action: 'value_loss_application.output_verified',
          entityType: 'value_loss_application', entityId: applicationId })
      })
    },
    async reportSource(organizationId: string, applicationId: string, entryId: string, observationId?: string) {
      const row = (await pool.query<{ root: string; path: string; modified_at: Date; size: string }>(
        `SELECT e.root_key AS root,e.relative_path AS path,s.source_modified_at AS modified_at,s.source_size AS size
         FROM value_loss_application_sources s JOIN value_loss_archive_entries e
           ON e.organization_id=s.organization_id AND e.id=s.entry_id AND e.kind='document'
         JOIN storage_roots r ON r.organization_id=e.organization_id AND r.root_key=e.root_key AND r.is_active
         WHERE s.organization_id=$1 AND s.application_id=$2 AND s.entry_id=$3
           AND s.source_modified_at IS NOT NULL AND s.source_size BETWEEN 1 AND 25165824
           AND ($4::uuid IS NULL OR $4 = (SELECT o.id FROM value_loss_application_source_observations o
             WHERE o.organization_id=s.organization_id AND o.application_id=s.application_id AND o.entry_id=s.entry_id
             ORDER BY o.observed_at DESC,o.id DESC LIMIT 1))`,
        [organizationId, applicationId, entryId, observationId ?? null],
      )).rows[0]
      return row ? { root: row.root, path: row.path.split('/'), modifiedAt: row.modified_at.toISOString(), size: Number(row.size) } : null
    },
    async recordVehicleVerification(actor: Actor, applicationId: string, entryId: string, index: number, report: CaseResearchReportResult) {
      await withTransaction(pool, async client => {
        await lockApplication(client, actor.organizationId, applicationId)
        const write = await client.query(
          `INSERT INTO value_loss_application_vehicle_verifications
            (organization_id,application_id,entry_id,report_sha256,vehicle_index,evidence,confirmed_by_user_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (organization_id,application_id,entry_id,report_sha256,vehicle_index) DO UPDATE
           SET confirmed_at=clock_timestamp(), evidence=EXCLUDED.evidence, confirmed_by_user_id=EXCLUDED.confirmed_by_user_id
           WHERE ROW(EXCLUDED.entry_id,EXCLUDED.report_sha256,EXCLUDED.vehicle_index,EXCLUDED.evidence) IS DISTINCT FROM (
             SELECT ROW(v.entry_id,v.report_sha256,v.vehicle_index,v.evidence)
             FROM value_loss_application_vehicle_verifications v
             WHERE v.organization_id=$1 AND v.application_id=$2 ${latestVehicleOrder}
           )`,
          [actor.organizationId, applicationId, entryId, report.sha256, index, JSON.stringify(report), actor.actorUserId],
        )
        if (write.rowCount) await audit.record(client, { ...actor, action: 'value_loss_application.vehicle_selected',
          entityType: 'value_loss_application', entityId: applicationId, details: { entryId, reportSha256: report.sha256, selectionType: report.target } })
      })
    },
    async loadCalculation(organizationId: string, applicationId: string) {
      const row = (await pool.query<{ input: unknown; result: unknown; created_at: Date }>(
        `SELECT input,result,created_at FROM value_loss_application_calculations
         WHERE organization_id=$1 AND application_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1`, [organizationId, applicationId],
      )).rows[0]
      return row ? { input: row.input, result: row.result, savedAt: row.created_at.toISOString() } : null
    },
    async saveCalculation(actor: Actor, applicationId: string, input: ValueLossCalculatorRequest, result: ValueLossCalculatorResponse) {
      const digest = createHash('sha256').update(JSON.stringify([input, result])).digest('hex')
      await withTransaction(pool, async client => {
        await client.query('SELECT 1 FROM value_loss_applications WHERE organization_id=$1 AND id=$2 FOR UPDATE', [actor.organizationId, applicationId])
        const prior = (await client.query<{ digest: string }>(
          `SELECT digest FROM value_loss_application_calculations WHERE organization_id=$1 AND application_id=$2
           ORDER BY created_at DESC,id DESC LIMIT 1`, [actor.organizationId, applicationId],
        )).rows[0]
        if (prior?.digest === digest) return
        await client.query(
          `INSERT INTO value_loss_application_calculations (organization_id,application_id,id,input,result,digest,created_by_user_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [actor.organizationId, applicationId, uuidv7(), JSON.stringify(input), JSON.stringify(result), digest, actor.actorUserId],
        )
        await audit.record(client, { ...actor, action: 'value_loss_application.calculated', entityType: 'value_loss_application',
          entityId: applicationId, details: { amountMinor: result.amountMinor, ruleVersion: result.ruleVersion } })
      })
    },
    linkSource,
    async sourceObservation(organizationId: string, applicationId: string, root: string, path: string, kind: Source['kind']) {
      return (await pool.query<{ id: string }>(
        `SELECT o.id FROM value_loss_application_source_observations o
         JOIN value_loss_archive_entries e ON e.organization_id=o.organization_id AND e.id=o.entry_id
         WHERE o.organization_id=$1 AND o.application_id=$2 AND e.root_key=$3 AND e.relative_path=$4 AND e.kind=$5
         ORDER BY o.observed_at DESC,o.id DESC LIMIT 1`, [organizationId, applicationId, root, path, kind],
      )).rows[0]?.id ?? null
    },
    async listSources(organizationId: string, applicationId: string) {
      return (await pool.query(
        `SELECT e.id,e.root_key AS root,e.relative_path AS path,e.kind,s.confirmed_at AS "confirmedAt"
         FROM value_loss_application_sources s JOIN value_loss_archive_entries e
           ON e.organization_id=s.organization_id AND e.id=s.entry_id
         WHERE s.organization_id=$1 AND s.application_id=$2 ORDER BY e.root_key,e.relative_path,e.kind`,
        [organizationId, applicationId],
      )).rows
    },
    async listDocumentTypes(organizationId: string, applicationId: string) {
      return (await pool.query(
        `SELECT s.entry_id AS "entryId",o.id AS "observationId",d.document_type AS "documentType"
         FROM value_loss_application_sources s
         JOIN value_loss_archive_entries e ON e.organization_id=s.organization_id AND e.id=s.entry_id AND e.kind='document'
         ${latestObservation}
         WHERE s.organization_id=$1 AND s.application_id=$2`, [organizationId, applicationId],
      )).rows
    },
    async updateDocumentType(actor: Actor, applicationId: string, input: z.infer<typeof valueLossApplicationDocumentTypeUpdateSchema>) {
      return withTransaction(pool, async client => {
        const key = [actor.organizationId, applicationId, input.entryId]
        const locked = await client.query(
          `SELECT 1 FROM value_loss_application_sources s
           JOIN value_loss_archive_entries e ON e.organization_id=s.organization_id AND e.id=s.entry_id AND e.kind='document'
           WHERE s.organization_id=$1 AND s.application_id=$2 AND s.entry_id=$3 FOR UPDATE OF s`, key,
        )
        if (!locked.rowCount) return 'missing'
        const current = (await client.query<{ id: string; document_type: string | null }>(
          `SELECT o.id,d.document_type FROM value_loss_application_sources s ${latestObservation}
           WHERE s.organization_id=$1 AND s.application_id=$2 AND s.entry_id=$3`, key,
        )).rows[0]
        if (current?.id !== input.observationId) return 'conflict'
        if (current.document_type === input.documentType) return 'saved'
        if (current.document_type !== input.previousType) return 'conflict'
        const revision = [...key, input.observationId]
        if (input.documentType === null) {
          await client.query(`DELETE FROM value_loss_application_document_types
            WHERE organization_id=$1 AND application_id=$2 AND entry_id=$3 AND observation_id=$4`, revision)
        } else {
          await client.query(
            `INSERT INTO value_loss_application_document_types
               (organization_id,application_id,entry_id,observation_id,document_type) VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (organization_id,application_id,entry_id,observation_id)
             DO UPDATE SET document_type=excluded.document_type`, [...revision, input.documentType],
          )
        }
        await audit.record(client, { ...actor, action: 'value_loss_application.document_type_updated',
          entityType: 'value_loss_application', entityId: applicationId,
          details: { entryId: input.entryId, observationId: input.observationId, previousType: current.document_type, documentType: input.documentType } })
        return 'saved'
      })
    },
    async listRoots(organizationId: string) {
      return (await pool.query<{ key: string; label: string }>(
        `SELECT r.root_key AS key,r.label FROM value_loss_archive_roots a
         JOIN storage_roots r USING (organization_id,root_key)
         WHERE r.organization_id=$1 AND r.is_active ORDER BY r.label,r.root_key`, [organizationId],
      )).rows
    },
    async create(actor: Actor, input: ValueLossApplicationCreate, folder?: Source) {
      const reference = input.externalReference ?? null
      const digest = createDigest(input)
      const key = [actor.organizationId, actor.actorUserId, input.requestKey]
      return withTransaction(pool, async client => {
        const inserted = (await client.query<ApplicationRow>(
          `INSERT INTO value_loss_applications (organization_id,created_by_user_id,request_key,id,external_reference,request_digest)
           VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (organization_id,created_by_user_id,request_key) DO NOTHING
           RETURNING ${columns}`,
          [...key, uuidv7(), reference, digest],
        )).rows[0]
        if (inserted) {
          if (folder) await linkSource(actor, inserted.id, folder, client)
          await audit.record(client, { ...actor, action: 'value_loss_application.created', entityType: 'value_loss_application', entityId: inserted.id })
          return toApplication(inserted)
        }
        const previous = (await client.query<ApplicationRow & { request_digest: string }>(
          `SELECT ${columns},request_digest FROM value_loss_applications
           WHERE organization_id=$1 AND created_by_user_id=$2 AND request_key=$3`, key,
        )).rows[0]
        return previous?.request_digest === digest ? toApplication(previous) : null
      })
    },
    async read(organizationId: string, id: string) {
      const row = (await pool.query<ApplicationRow>(
        `SELECT ${columns},${workflow} FROM value_loss_applications a WHERE organization_id=$1 AND id=$2`, [organizationId, id],
      )).rows[0]
      return row ? toApplication(row) : null
    },
    async list(organizationId: string, query: ValueLossApplicationQuery) {
      const { rows } = await pool.query<ApplicationRow>(
        `SELECT ${columns},${workflow} FROM value_loss_applications a
         WHERE organization_id=$1 AND ($2::text IS NULL OR status=$2)
           AND ($3::text IS NULL OR strpos(lower(coalesce(external_reference,'')),lower($3))>0 OR strpos(id::text,lower($3))>0)
         ORDER BY created_at DESC,id DESC OFFSET $4 LIMIT $5`,
        [organizationId, query.status ?? null, query.search || null, query.offset, query.limit + 1],
      )
      return { items: rows.slice(0, query.limit).map(toApplication), nextOffset: rows.length > query.limit ? query.offset + query.limit : null }
    },
  }
}
