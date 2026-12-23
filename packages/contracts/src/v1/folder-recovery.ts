import { z } from 'zod'
import { parsePlateNumber } from '@hasarbotu/domain'
import { idSchema, plateNumberSchema, relativePathSchema } from '../common/primitives.js'

export const folderRecoveryQuerySchema = z.strictObject({ search: z.string().trim().min(1).max(120) })
export const folderCheckSchema = z.strictObject({
  id: idSchema,
  requestedAt: z.string().datetime(),
  completedAt: z.string().datetime().nullable(),
  repaired: z.number().int().nonnegative().nullable(),
  remaining: z.number().int().nonnegative().nullable(),
})
export const folderRecoveryResponseSchema = z.strictObject({
  items: z.array(z.strictObject({
    caseId: idSchema, plate: z.string(), officeNumber: z.string(),
    relativePath: relativePathSchema.nullable(),
    status: z.enum(['verified', 'needs_check', 'manually_archived']),
  })).max(50),
  latestCheck: folderCheckSchema.nullable(),
})
export type FolderRecoveryResponse = z.infer<typeof folderRecoveryResponseSchema>
export type FolderCheck = z.infer<typeof folderCheckSchema>

export const folderAlertsResponseSchema = z.strictObject({
  scannedAt: z.string().datetime().nullable(),
  sourceCheckedAt: z.string().datetime().nullable(),
  notices: z.array(z.string()),
  items: z.array(z.strictObject({
    caseId: idSchema.nullable(),
    office: z.string().nullable(),
    plate: z.string(),
    archived: z.boolean(),
    lifecycleStatus: z.enum(['open', 'closed']).optional(),
    reasons: z.array(z.strictObject({
      code: z.string(), title: z.string(), step: z.string(),
      level: z.enum(['blocked', 'warning', 'waiting']),
    })).min(1),
  })),
})
export type FolderAlertsResponse = z.infer<typeof folderAlertsResponseSchema>

export const folderManagementQuerySchema = folderRecoveryQuerySchema.extend({
  search: folderRecoveryQuerySchema.shape.search.optional(),
  includeRemoved: z.enum(['true', 'false']).default('false'),
  archiveAudit: z.literal('true').optional(),
  after: idSchema.optional(),
}).refine(input => Boolean(input.search) !== Boolean(input.archiveAudit) && (!input.after || Boolean(input.archiveAudit)))
const folderManagementDecisionFields = {
  expectedVersion: z.number().int().positive(),
  expectedLocationVersion: z.number().int().positive().nullable(),
  reason: z.enum(['missing_folder', 'duplicate', 'wrong_link', 'other']),
  explanation: z.string().trim().min(3).max(1000),
}
const correctedPlateSchema = plateNumberSchema.transform(value => {
  const plate = parsePlateNumber(value)
  return plate.ok ? String(plate.value) : z.NEVER
})
export const folderManagementDecisionSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...folderManagementDecisionFields, action: z.enum(['remove', 'recover', 'dispute']) }),
  z.strictObject({ ...folderManagementDecisionFields, action: z.literal('correct_plate'),
    renameFolder: z.literal(true).optional(),
    correctedPlate: correctedPlateSchema,
  }),
])
export const casePlateCorrectionCommandSchema = z.discriminatedUnion('action', [
  z.strictObject({ expectedVersion: folderManagementDecisionFields.expectedVersion,
    expectedLocationVersion: folderManagementDecisionFields.expectedLocationVersion, explanation: folderManagementDecisionFields.explanation,
    action: z.literal('correct_plate'), correctedPlate: correctedPlateSchema }),
  z.strictObject({ expectedVersion: folderManagementDecisionFields.expectedVersion,
    expectedLocationVersion: z.number().int().positive(), explanation: folderManagementDecisionFields.explanation,
    action: z.literal('cancel') }),
])
export const casePlateCorrectionStateSchema = z.strictObject({ correction: z.strictObject({
  version: folderManagementDecisionFields.expectedVersion,
  locationVersion: folderManagementDecisionFields.expectedLocationVersion,
  availability: z.enum(['ready', 'pending', 'waiting_for_folder', 'busy']),
  plate: plateNumberSchema,
  pendingPlate: plateNumberSchema.nullable(),
  issue: z.string().nullable(),
}).nullable() })
export const folderManagementResponseSchema = z.strictObject({
  items: z.array(folderRecoveryResponseSchema.shape.items.element.extend({
    version: z.number().int().positive(),
    locationVersion: z.number().int().positive().nullable(),
    archived: z.boolean(),
    lifecycleStatus: z.enum(['open', 'closed']),
    caseType: z.enum(['traffic', 'casco']).nullable(),
    insurerClaimNumber: z.string().nullable(),
    lossDate: z.string().nullable(),
    storageRootKey: z.string().nullable(),
    sourceFolderId: z.string().nullable(),
    locationUpdatedAt: z.string().datetime().nullable(),
    disposition: z.enum(['removed', 'recovery_requested']).nullable(),
    explanation: z.string().nullable(),
    hasActiveOperations: z.boolean(),
    pendingCorrectedPlate: z.string().nullable().optional(),
    documentCount: z.number().int().nonnegative(),
    noteCount: z.number().int().nonnegative(),
    registeredIdentity: z.enum(['workspace', 'pcloud']).nullable().optional(),
  })).max(50),
  truncated: z.boolean(),
  nextArchiveCursor: idSchema.nullable().optional(),
  latestCheck: folderCheckSchema.nullable(),
})
export type FolderManagementResponse = z.infer<typeof folderManagementResponseSchema>
export type FolderManagementDecision = z.infer<typeof folderManagementDecisionSchema>
