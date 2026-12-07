import { z } from 'zod'
import { caseFilePath, caseResearchEvidenceInput, caseResearchEvidenceResult, caseResearchMarketApproval, caseResearchMarketInput, caseResearchPowertrainResolution, caseResearchReportResult, caseResearchTsbInput } from '../storage/case-files.js'

export const valueLossApplicationsRoute = '/api/v1/value-loss-applications'
export const valueLossApplicationStatusSchema = z.enum(['registered', 'review', 'processing', 'resolved', 'archived'])
export const valueLossApplicationParamsSchema = z.strictObject({ applicationId: z.uuid() })
export const valueLossApplicationCreateSchema = z.strictObject({
  requestKey: z.uuid(),
  externalReference: z.string().trim().min(1).max(160).optional(),
  folder: z.strictObject({
    root: z.string().min(1).max(120),
    path: caseFilePath,
    modifiedAt: z.iso.datetime().optional(),
    confirmed: z.literal(true),
  }).optional(),
})
export const valueLossApplicationQuerySchema = z.strictObject({
  search: z.string().trim().max(160).optional(),
  status: valueLossApplicationStatusSchema.optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(25),
})
export const valueLossApplicationSchema = z.strictObject({
  id: z.uuid(),
  externalReference: z.string().nullable(),
  status: valueLossApplicationStatusSchema,
  createdAt: z.iso.datetime(),
  researchStatus: z.enum(['pending', 'partial', 'complete']).default('pending'),
  vehicleStatus: z.enum(['review', 'technical-pilot', 'operator-confirmed']).default('review'),
  damageStatus: z.enum(['review', 'technical-review']).default('review'),
  acceptanceStatus: z.enum(['pending', 'accepted']).default('pending'),
})
export const valueLossApplicationPageSchema = z.strictObject({
  items: z.array(valueLossApplicationSchema),
  nextOffset: z.number().int().nullable(),
})
export type ValueLossApplication = z.infer<typeof valueLossApplicationSchema>
export type ValueLossApplicationCreate = z.infer<typeof valueLossApplicationCreateSchema>
export type ValueLossApplicationQuery = z.infer<typeof valueLossApplicationQuerySchema>

export const valueLossArchiveBrowseSchema = z.strictObject({
  root: z.string().min(1).max(120),
  path: caseFilePath,
})
const archivePdfSchema = valueLossArchiveBrowseSchema.extend({
  path: caseFilePath.min(1),
  modifiedAt: z.iso.datetime(),
  size: z.number().int().positive(),
})
export const valueLossArchiveInspectionSchema = archivePdfSchema
const valueLossArchiveInspectionCategorySchema = z.enum([
  'expert-report-candidate', 'application-letter', 'registration', 'power-of-attorney', 'accident-report',
  'repair-invoice', 'tsb', 'market-comparable', 'value-loss-report', 'unknown',
])
export type ValueLossArchiveInspectionCategory = z.infer<typeof valueLossArchiveInspectionCategorySchema>
const archiveInspectionSource = z.strictObject({
  page: z.number().int().positive(),
  box: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  method: z.enum(['pdf-text', 'regional-ocr']),
})
export const valueLossArchiveInspectionResultSchema = z.strictObject({
  category: valueLossArchiveInspectionCategorySchema,
  sha256: z.hash('sha256'),
  parser: z.literal('expert-report/2'),
  source: archiveInspectionSource.optional(),
  basis: z.enum(['heading', 'expert-report-layout', 'value-loss-report-layout', 'valuation-service-invoice']).optional(),
  alternatives: z.array(z.strictObject({
    category: valueLossArchiveInspectionCategorySchema.exclude(['unknown']),
    source: archiveInspectionSource,
    basis: z.enum(['heading', 'expert-report-layout', 'value-loss-report-layout']),
  })).min(2).max(9).optional(),
})
const applicationResolutionInput = caseResearchPowertrainResolution.omit({ sourcePath: true, reportSha256: true }).extend({ sourceEntryId: z.uuid() })
const applicationResolutionCommand = z.strictObject({
  source: archivePdfSchema,
  input: applicationResolutionInput,
})
export const valueLossArchiveReportCommandSchema = archivePdfSchema.extend({
  selection: z.strictObject({ vehicleIndex: z.number().int().nonnegative(), reportSha256: z.hash('sha256'), confirmed: z.literal(true) }).optional(),
  resolution: applicationResolutionCommand.optional(),
})
export const valueLossApplicationReportSchema = z.strictObject({
  entryId: z.uuid(),
  selection: valueLossArchiveReportCommandSchema.shape.selection,
  resolution: applicationResolutionInput.optional(),
}).refine(input => !input.resolution || Boolean(input.selection))
export const valueLossApplicationMarketRequestSchema = z.strictObject({
  entryId: z.uuid(), reportSha256: z.hash('sha256'), vehicleIndex: z.number().int().nonnegative(),
})
export const valueLossMarketCandidateSchema = z.strictObject({
  url: z.url().max(500), amountKurus: z.number().int().positive().optional(),
  mileageKm: z.number().int().nonnegative().optional(), title: z.string().trim().min(1).max(200).optional(),
  vehicle: caseResearchEvidenceInput.shape.vehicle.partial().optional(), listingDate: z.iso.date().optional(),
  observedAt: z.iso.datetime().optional(), availability: z.enum(['active', 'removed', 'restricted', 'unknown']).optional(),
  assessment: z.enum(['technical-match', 'review', 'excluded']).optional(), reason: z.string().trim().min(1).max(600).optional(),
  damageStatus: z.enum(['reported', 'unknown', 'conflict']).optional(), priceStatus: z.enum(['reported', 'full', 'conditional', 'unknown']).optional(),
  group: z.enum(['priority', 'reserve']).optional(), channel: z.enum(['provider', 'operator']).optional(),
})
export type ValueLossMarketCandidate = z.infer<typeof valueLossMarketCandidateSchema>
export const valueLossApplicationMarketResponseSchema = z.strictObject({
  items: z.array(valueLossMarketCandidateSchema),
  blocked: z.boolean(), unavailable: z.boolean(),
})
export const valueLossArchivePageSchema = z.strictObject({
  path: caseFilePath,
  entries: z.array(z.strictObject({
    name: z.string(),
    kind: z.enum(['folder', 'document']),
    size: z.number().int().nonnegative().nullable(),
    modifiedAt: z.iso.datetime(),
  })).max(2000),
  omitted: z.number().int().nonnegative(),
})
export const valueLossArchiveLinkSchema = valueLossArchiveBrowseSchema.extend({
  kind: z.enum(['folder', 'document']),
  modifiedAt: z.iso.datetime().optional(),
  size: z.number().int().nonnegative().optional(),
  confirmed: z.literal(true),
})
export type ValueLossArchivePage = z.infer<typeof valueLossArchivePageSchema>
export const valueLossArchiveScanSchema = z.strictObject({
  folders: z.array(valueLossArchivePageSchema).max(256),
  truncated: z.boolean(),
  equalSizeGroups: z.number().int().nonnegative(),
})
export const valueLossApplicationSourcesSchema = z.strictObject({
  sources: z.array(z.strictObject({
    id: z.uuid(), root: z.string(), path: z.string(), kind: z.enum(['folder', 'document']), confirmedAt: z.iso.datetime(),
  })),
})
export const valueLossDocumentTypeSchema = z.enum([
  'expert-report', 'application-letter', 'registration', 'power-of-attorney', 'accident-report',
  'damage-photo', 'repair-invoice', 'tsb', 'market-comparable', 'value-loss-report', 'other',
])
export type ValueLossDocumentType = z.infer<typeof valueLossDocumentTypeSchema>
export const valueLossApplicationDocumentTypesSchema = z.strictObject({
  documents: z.array(z.strictObject({
    entryId: z.uuid(), observationId: z.uuid(), documentType: valueLossDocumentTypeSchema.nullable(),
  })),
})
export const valueLossApplicationDocumentTypeUpdateSchema = z.strictObject({
  entryId: z.uuid(), observationId: z.uuid(), documentType: valueLossDocumentTypeSchema.nullable(),
  previousType: valueLossDocumentTypeSchema.nullable(),
})
export const valueLossArchivePdfPageSchema = z.strictObject({
  kind: z.literal('pdf'), src: z.string().max(32_000_000).regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/u),
  page: z.number().int().positive(), pageCount: z.number().int().positive(), sha256: z.hash('sha256').optional(),
})
export const valueLossArchivePdfPreviewCommandSchema = archivePdfSchema.extend({
  page: z.number().int().min(1).max(10000), sha256: z.hash('sha256').optional(),
})
export const valueLossArchiveRootsSchema = z.strictObject({ roots: z.array(z.strictObject({ key: z.string(), label: z.string() })) })
export const valueLossApplicationOutputCommandSchema = valueLossApplicationParamsSchema.extend({ workspaceId: z.uuid() })
export const valueLossApplicationOutputSchema = z.strictObject({
  workspaceId: z.uuid(),
  relativePath: z.string().regex(/^application-[0-9a-f-]{36}$/u),
})
export const valueLossApplicationWorkspaceSchema = z.strictObject({
  output: valueLossApplicationOutputSchema.nullable(),
  vehicle: z.strictObject({
    entryId: z.uuid(),
    report: caseResearchReportResult,
    damageRecord: z.string().nullable(),
  }).nullable(),
})
export const valueLossApplicationUpdateSchema = z.strictObject({
  status: valueLossApplicationStatusSchema,
  previousStatus: valueLossApplicationStatusSchema,
})
export const valueLossApplicationHistorySchema = z.strictObject({
  events: z.array(z.strictObject({ id: z.uuid(), action: z.string(), occurredAt: z.iso.datetime() })),
})
export const valueLossApplicationCaseLinkSchema = z.strictObject({ caseId: z.uuid() })
export const valueLossApplicationCasesSchema = z.strictObject({
  cases: z.array(z.strictObject({ id: z.uuid(), officeNumber: z.string() })),
})
const applicationEvidenceInput = caseResearchEvidenceInput.omit({ path: true, version: true })
const damageRecord = z.string().regex(/^Hasar-Arac-Bagi-[0-9a-f]{64}\.json$/u)
const damageScope = z.strictObject({
  page: z.number().int().min(1).max(40), firstTablePage: z.number().int().min(1).max(40), lastTablePage: z.number().int().min(1).max(40),
  excerpt: z.string().trim().min(5).max(120),
}).refine(value => value.firstTablePage <= value.lastTablePage)
const acceptanceAmount = z.strictObject({
  confirmed: z.literal(true),
  repairAmountKurus: z.number().int().positive(),
  reason: z.string().trim().min(10).max(1000),
})
const acceptanceReportPage = z.number().int().min(1).max(10_000)
export const valueLossApplicationAcceptanceDecisionSchema = z.union([
  acceptanceAmount.extend({
    reportCostPage: acceptanceReportPage,
    costSource: z.strictObject({ kind: z.literal('report') }),
  }),
  acceptanceAmount.extend({
    costSource: z.strictObject({ kind: z.literal('manual') }),
  }),
  acceptanceAmount.extend({
    reportCostPage: acceptanceReportPage,
    costSource: z.strictObject({
      entryId: z.uuid(), observationId: z.uuid(), sha256: z.hash('sha256'), page: acceptanceReportPage,
    }),
  }),
])
export const valueLossApplicationAcceptanceSchema = z.strictObject({
  status: z.literal('accepted'),
  packageSha256: z.hash('sha256'),
  binding: valueLossApplicationMarketRequestSchema,
  damageRecord,
  decision: valueLossApplicationAcceptanceDecisionSchema,
  approvedBy: z.uuid(),
  approvedAt: z.iso.datetime(),
})
const applicationResearchOperationSchema = z.discriminatedUnion('action', [
  applicationEvidenceInput.extend({ action: z.literal('verify'), includeComparables: z.literal(true).optional() }),
  applicationEvidenceInput.extend({ action: z.literal('package'), partial: z.literal(true).optional(), damageRecord: damageRecord.optional() }),
  caseResearchTsbInput.omit({ path: true, version: true }).extend({ action: z.literal('tsb') }),
  caseResearchMarketInput.omit({ path: true, version: true }).extend({ action: z.literal('listing'), observedAt: z.iso.datetime() }),
  z.strictObject({ action: z.literal('market-candidates'), items: z.array(valueLossMarketCandidateSchema).min(1).max(20).optional() }),
  caseResearchEvidenceInput.pick({ vehicle: true, type: true }).extend({
    action: z.literal('listing-approval'), capture: caseResearchMarketApproval,
  }),
  damageScope.safeExtend({ action: z.literal('bind-damage'), confirmed: z.literal(true) }),
  z.strictObject({ action: z.literal('accept'), damageRecord: damageRecord.optional(),
    packageSha256: z.hash('sha256').optional(), decision: valueLossApplicationAcceptanceDecisionSchema.optional() }),
])
export const valueLossMarketCandidatesSchema = z.strictObject({
  items: z.array(valueLossMarketCandidateSchema.extend({
    approval: z.strictObject({ capture: caseResearchMarketApproval, operator: z.uuid(), observedAt: z.iso.datetime() }).optional(),
    evidenceSha256: z.hash('sha256').optional(),
  })),
})
export const valueLossMarketApprovalSchema = valueLossMarketCandidatesSchema.shape.items.element.shape.approval.unwrap()
export const valueLossApplicationEvidenceSummarySchema = caseResearchEvidenceResult.extend({
  evidenceUrls: z.array(z.url().max(500)).max(200).optional(),
  comparables: z.array(z.strictObject({
    url: z.url().max(500), priceKurus: z.number().int().positive(), mileageKm: z.number().int().nonnegative(),
  })).max(3).optional(),
})
export const valueLossApplicationDamageRecordSchema = z.strictObject({ name: damageRecord, status: z.literal('technical-review') })
export const valueLossApplicationResearchSchema = z.strictObject({
  binding: valueLossApplicationMarketRequestSchema,
  operation: applicationResearchOperationSchema,
})
export const valueLossApplicationResearchCommandSchema = z.strictObject({
  applicationId: z.uuid(), workspaceId: z.uuid(), owner: z.uuid(),
  source: archivePdfSchema,
  costSource: archivePdfSchema.optional(),
  resolution: applicationResolutionCommand.extend({ sourceSha256: z.hash('sha256') }).optional(),
  binding: valueLossApplicationMarketRequestSchema,
  operation: applicationResearchOperationSchema,
})
export const valueLossApplicationResearchPackageSchema = z.strictObject({
  name: z.string().regex(/^Deger-Kaybi-Arastirma-(?:Kismi-)?[0-9a-f]{24}\.zip$/u),
  sha256: z.hash('sha256'), summary: caseResearchEvidenceResult,
  researchStatus: z.enum(['partial', 'complete']), acceptance: z.enum(['pending', 'accepted']),
  context: z.strictObject({
    binding: valueLossApplicationMarketRequestSchema, damageRecord: damageRecord.optional(), technicalPilot: z.boolean(), filedBy: z.uuid(),
    damageScope: damageScope.optional(),
  }).optional(),
  decision: valueLossApplicationAcceptanceSchema.optional(),
})
export const valueLossApplicationFilingSchema = z.strictObject({ package: valueLossApplicationResearchPackageSchema.nullable() })
