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
const operatorVehicleSelection = z.strictObject({
  vehicleIndex: z.number().int().nonnegative(), reportSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  excerpt: z.string().trim().min(8).max(160).optional(), reason: z.string().trim().min(10).max(500).optional(), confirmed: z.literal(true),
})
const operatorVehicleRecordName = z.string().regex(/^Talep-Araci-[a-f0-9]{64}\.json$/u)
const powertrainRecordName = z.string().regex(/^Motor-Yakit-[a-f0-9]{64}\.json$/u)
export const caseResearchBindingRecordName = z.string().regex(/^Hasar-Arac-Bagi-[a-f0-9]{64}\.json$/u)
export const caseResearchPowertrainResolution = z.strictObject({
  sourcePath: caseFilePath.min(1), sourceKind: z.enum(['registration', 'vehicle-record']),
  reportSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  page: z.number().int().min(1).max(500), engine: z.string().trim().min(1).max(120),
  fuel: z.string().trim().min(1).max(120), type: z.string().trim().min(1).max(120),
  reason: z.string().trim().min(10).max(500), confirmed: z.literal(true),
})
export const caseResearchReportInput = z.strictObject({
  path: caseFilePath.min(1), version: caseFileVersion, confirmCaseVehicle: z.boolean(), operatorSelection: operatorVehicleSelection.optional(),
  powertrainResolution: caseResearchPowertrainResolution.optional(),
})
export type CaseResearchReportInput = z.infer<typeof caseResearchReportInput>
export const caseResearchReportResult = z.strictObject({
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  target: z.enum(['matched', 'review', 'operator_confirmed', 'technical_pilot']),
  operatorRecord: operatorVehicleRecordName.optional(),
  accidentDate: z.iso.date().nullable(),
  accidentDateConflict: z.boolean(),
  totalLossPage: z.number().int().positive().optional(),
  vehicles: z.array(z.strictObject({
    role: z.enum(['insured', 'victim', 'counterparty', 'claimant']), page: z.number().int().positive(), selected: z.boolean(), description: z.string().max(320).optional(),
  })),
  fields: z.array(z.strictObject({
    key: z.enum(['brand', 'type', 'trim', 'modelYear', 'mileage', 'model', 'engine', 'fuel', 'transmission', 'body', 'plate', 'registrationDate', 'usage', 'marketValue', 'faultCandidate']),
    value: z.string().max(160), page: z.number().int().positive(),
  })),
  powertrainConflict: z.array(z.strictObject({
    value: z.string().max(160), text: z.string().max(500), page: z.number().int().positive(),
    box: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  })).optional(),
  powertrainResolution: z.strictObject({
    ...caseResearchPowertrainResolution.shape, sourceSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    record: powertrainRecordName,
  }).optional(),
  pendingRegions: z.number().int().nonnegative(),
})
export type CaseResearchReportResult = z.infer<typeof caseResearchReportResult>
const researchText = z.string().trim().min(1).max(120)
export const caseResearchVehicle = z.strictObject({
  brand: researchText, model: researchText, modelYear: z.number().int().min(1900).max(2200), trim: researchText,
  engine: researchText, fuel: researchText, transmission: researchText, body: researchText,
  mileageKm: z.number().int().min(0).max(10_000_000), damageHistory: z.string().trim().max(120).default(''),
})
export const caseResearchEvidenceInput = z.strictObject({
  path: caseFilePath.min(1), version: caseFileVersion, vehicle: caseResearchVehicle.extend({ mileageKm: caseResearchVehicle.shape.mileageKm.nullable() }),
  code: z.string().regex(/^\d{1,8}-\d{1,8}$/u).optional(), type: researchText.optional(), mileageToleranceKm: z.number().int().min(0).max(100_000).optional(),
  scope: z.literal('market').optional(),
})
export const caseResearchPackageInput = caseResearchEvidenceInput.extend({
  partial: z.literal(true).optional(), operatorRecord: operatorVehicleRecordName.optional(),
  powertrainRecord: powertrainRecordName.optional(),
  bindingRecord: caseResearchBindingRecordName.optional(), finalAcceptance: z.literal(true).optional(),
  reportPath: caseFilePath.min(1), reportSha256: z.string().regex(/^[a-f0-9]{64}$/u),
})
export const caseResearchTsbVehicle = z.strictObject({
  code: z.string().regex(/^\d{1,8}-\d{1,8}$/u), brand: researchText, type: researchText,
  modelYear: z.number().int().min(1900).max(2200),
})
export const caseResearchTsbPeriod = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('current') }),
  z.strictObject({ kind: z.literal('historical'), day: z.iso.date() }),
])
export const caseResearchTsbQuery = z.strictObject({
  vehicle: caseResearchTsbVehicle.extend({ code: caseResearchTsbVehicle.shape.code.optional() }), period: caseResearchTsbPeriod,
  optionId: z.string().regex(/^[0-9]+(?:[-|][0-9]+)*$/u).max(48).optional(),
})
export const caseResearchTsbCapture = caseResearchTsbQuery.omit({ optionId: true }).extend({
  vehicle: caseResearchTsbVehicle,
  publishedOn: z.iso.date().optional(), observedAt: z.iso.datetime(), amountKurus: z.number().int().positive(),
  url: z.url().max(500), screenshot: z.base64().max(850_000),
  channel: z.enum(['desktop', 'operator-browser']).optional(),
})
export const caseResearchTsbInput = z.strictObject({
  path: caseFilePath.min(1), version: caseFileVersion, capture: caseResearchTsbCapture,
})
export type CaseResearchTsbQuery = z.infer<typeof caseResearchTsbQuery>
export type CaseResearchTsbCapture = z.infer<typeof caseResearchTsbCapture>
export const caseResearchMarketApproval = z.strictObject({
  url: z.url().max(500), vehicle: caseResearchVehicle, listingDate: z.iso.date(),
  priceKurus: z.number().int().positive(),
  priceKind: z.literal('full').optional(), reviewNote: z.string().trim().min(10).max(500).optional(),
  sellerKey: z.string().regex(/^[a-f0-9]{64}$/u), visualKey: z.string().regex(/^[a-f0-9]{64}$/u), confirmed: z.literal(true),
})
export const CASE_RESEARCH_MARKET_PNG_MAX_BYTES = 630_000
export const caseResearchMarketCapture = caseResearchMarketApproval.extend({
  screenshot: z.base64().min(1).max(Math.ceil(CASE_RESEARCH_MARKET_PNG_MAX_BYTES / 3) * 4),
})
export type CaseResearchMarketApproval = z.infer<typeof caseResearchMarketApproval>
export const caseResearchMarketInput = z.strictObject({
  path: caseFilePath.min(1), version: caseFileVersion, capture: caseResearchMarketCapture,
})
export type CaseResearchMarketCapture = z.infer<typeof caseResearchMarketCapture>
const researchBinding = z.strictObject({
  path: caseFilePath.min(1), version: caseFileVersion, reportPath: caseFilePath.min(1),
  reportSha256: z.string().regex(/^[a-f0-9]{64}$/u), page: z.number().int().min(1).max(40),
  firstTablePage: z.number().int().min(1).max(40), lastTablePage: z.number().int().min(1).max(40),
  excerpt: z.string().trim().min(5).max(120), confirmed: z.literal(true),
  operatorRecord: operatorVehicleRecordName.optional(),
})
export const caseResearchBindingInput = researchBinding.refine(value => value.firstTablePage <= value.lastTablePage)
export type CaseResearchBindingInput = z.infer<typeof caseResearchBindingInput>
const researchSourceResult = z.strictObject({
  status: z.enum(['verified', 'review', 'insufficient']),
  amountKurus: z.number().int().positive().optional(),
  count: z.number().int().min(0).optional(),
  source: z.string().max(500).optional(),
  sources: z.array(z.string().max(500)).max(3).optional(),
  reviewCount: z.number().int().nonnegative().optional(),
  mileageComparison: z.enum(['known', 'unknown']).optional(),
  statistics: z.strictObject({
    minKurus: z.number().int().positive(), maxKurus: z.number().int().positive(),
    averageKurus: z.number().int().positive(), spreadKurus: z.number().int().nonnegative(),
    spreadPercent: z.number().nonnegative(),
  }).optional(),
})
export const caseResearchEvidenceResult = z.strictObject({
  currentTsb: researchSourceResult, historicalTsb: researchSourceResult, market: researchSourceResult,
})
export type CaseResearchEvidenceInput = z.infer<typeof caseResearchEvidenceInput>
export type CaseResearchPackageInput = z.infer<typeof caseResearchPackageInput>
export type CaseResearchEvidenceResult = z.infer<typeof caseResearchEvidenceResult>
export const caseFileAgentCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), location: caseFileLocation, path: caseFilePath }),
  z.strictObject({ action: z.literal('preview'), location: caseFileLocation, path: caseFilePath.min(1), page: caseFileVersion }),
  z.strictObject({ action: z.literal('download'), location: caseFileLocation, path: caseFilePath.min(1) }),
  z.strictObject({ action: z.literal('research-report'), location: caseFileLocation, path: caseFilePath.min(1),
    operator: z.strictObject({ selection: operatorVehicleSelection, owner: z.uuid(), caseId: z.uuid() }).optional(),
    resolution: z.strictObject({ input: caseResearchPowertrainResolution, owner: z.uuid(), caseId: z.uuid() }).optional(),
    claim: z.strictObject({ plate: z.string().max(24), sourceSha256: z.string().regex(/^[a-f0-9]{64}$/u) }).optional() }),
  z.strictObject({ action: z.literal('research-evidence'), location: caseFileLocation,
    ...caseResearchEvidenceInput.omit({ version: true }).shape, accidentDay: z.iso.date().nullable() }),
  z.strictObject({ action: z.literal('research-package'), location: caseFileLocation,
    ...caseResearchPackageInput.omit({ version: true }).shape, accidentDay: z.iso.date(),
    plate: z.string().max(24), owner: z.uuid(), caseId: z.uuid() }),
  z.strictObject({ action: z.literal('research-tsb'), location: caseFileLocation,
    ...caseResearchTsbInput.omit({ version: true }).shape, owner: z.uuid() }),
  z.strictObject({ action: z.literal('research-market'), location: caseFileLocation,
    ...caseResearchMarketInput.omit({ version: true }).shape, owner: z.uuid() }),
  z.strictObject({ action: z.literal('research-binding'), location: caseFileLocation,
    ...researchBinding.omit({ version: true }).shape,
    owner: z.uuid(), caseId: z.uuid(), plate: z.string().max(24) }).refine(value => value.firstTablePage <= value.lastTablePage),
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
