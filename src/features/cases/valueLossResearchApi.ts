import { caseResearchBindingRecordName, caseResearchEvidenceResult, caseResearchReportResult,
  parseListingUrl, type CaseResearchBindingInput, type CaseResearchEvidenceInput, type CaseResearchEvidenceResult, type CaseResearchMarketCapture, type CaseResearchPackageInput, type CaseResearchReportResult, type CaseResearchTsbCapture,
  type CaseResearchReportInput,
} from '@hasarbotu/contracts'
import { caseFileUrl } from './caseFileApi'

export class ResearchRequestError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super(code === 'research_source_restricted' ? 'TSB dosya erişimini kısıtladı.'
      : code === 'research_capture_expired' ? 'TSB ekran kırpımının süresi doldu. Güncel kırpımı ekleyin.'
      : code === 'research_period_changed' ? 'Vakanın kaza tarihi değişti. Dosyayı yenileyin.'
      : code === 'research_source_unverified' ? 'TSB Excel dosyası araç, dönem ve tutarla doğrulanamadı.'
      : code === 'research_binding_source_unverified' ? 'Seçilen araç bloğunda yeterli kaynak kanıtı bulunamadı. Rapordaki araç ve sayfayı kontrol edin.'
      : code === 'research_binding_required' ? 'Nihai kabul için seçili rapordaki hasar satırlarının talep aracına aidiyetini doğrulayın.'
      : code === 'research_identity_unverified' ? 'Araç kimliği veya rapor özeti doğrulanamadı. Raporu yeniden seçin ve araç bilgilerini kontrol edin.'
      : code === 'research_evidence_incomplete' ? 'Kanıt paketi eksik. Kaynakları yenileyin veya kısmi paketi kaydedin.'
      : code === 'research_discovery_unavailable' ? 'Aday sağlayıcı şu anda kullanılamıyor. İzinli ilan bağlantısı ve PNG kanıtı ekleyebilirsiniz.'
      : status === 401 ? 'Yeniden giriş yapın.' : status === 403 ? 'Araştırma yetkiniz bulunmuyor.'
      : status === 409 ? 'Dosya veya klasör değişti. Listeyi yenileyin.' : 'Araştırma tamamlanamadı. Yeniden deneyin.')
  }
}

async function request(caseId: string, operation: string, body: object, signal: AbortSignal) {
  const response = await fetch(caseFileUrl(caseId, '/' + operation), {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!response.ok) {
    const error = await response.json().catch(() => null) as { code?: unknown } | null
    throw new ResearchRequestError(response.status, typeof error?.code === 'string' ? error.code : undefined)
  }
  return response.json() as Promise<unknown>
}

export type MarketCandidate = { url: string; amountKurus: number; mileageKm?: number }

export interface ValueLossResearchPort {
  report(caseId: string, input: CaseResearchReportInput, signal: AbortSignal): Promise<CaseResearchReportResult>
  evidence(caseId: string, input: CaseResearchEvidenceInput, signal: AbortSignal): Promise<CaseResearchEvidenceResult>
  save(caseId: string, input: CaseResearchPackageInput, signal: AbortSignal): Promise<string>
  saveTsb?(caseId: string, input: { path: string[]; version: number; capture: CaseResearchTsbCapture }, signal: AbortSignal): Promise<CaseResearchEvidenceResult['currentTsb']>
  discover?(caseId: string, input: { brand: string; model: string; modelYear: number; mileageKm?: number;
    q?: string; yakit?: string; vites?: string; kasa?: string }, signal: AbortSignal): Promise<MarketCandidate[]>
  saveListing?(caseId: string, input: { path: string[]; version: number; capture: CaseResearchMarketCapture }, signal: AbortSignal): Promise<void>
  saveBinding?(caseId: string, input: CaseResearchBindingInput, signal: AbortSignal): Promise<string>
}

export const valueLossResearchPort: ValueLossResearchPort = {
  async report(caseId, input, signal) {
    return caseResearchReportResult.parse(await request(caseId, 'research-report', input, signal))
  },
  async evidence(caseId, input, signal) {
    return caseResearchEvidenceResult.parse(await request(caseId, 'research-evidence', input, signal))
  },
  async save(caseId, input, signal) {
    const result = await request(caseId, 'research-package', input, signal) as { name?: string } | null
    if (typeof result?.name !== 'string' || !/^Deger-Kaybi-Arastirma-(?:Kismi-)?[a-f0-9]{24}\.zip$/u.test(result.name)) {
      throw new ResearchRequestError(503)
    }
    return result.name
  },
  async saveTsb(caseId, input, signal) {
    const result = await request(caseId, 'research-tsb', input, signal) as { status?: string; amountKurus?: number; source?: string }
    if (result.status !== 'verified' || !Number.isSafeInteger(result.amountKurus) || !result.amountKurus || result.amountKurus <= 0) {
      throw new ResearchRequestError(503)
    }
    return { status: 'verified', amountKurus: result.amountKurus, ...(result.source ? { source: result.source } : {}) }
  },
  async discover(caseId, input, signal) {
    const data = await request(caseId, 'research-discover', input, signal) as { items?: unknown } | null
    if (!Array.isArray(data?.items)) throw new ResearchRequestError(503)
    return data.items.slice(0, 8).flatMap(item => parseListingUrl(item?.url)?.provider === 'kimbulur'
      && Number.isSafeInteger(item.amountKurus) && item.amountKurus > 0 ? [{ url: item.url, amountKurus: item.amountKurus, ...(Number.isSafeInteger(item.mileageKm) && item.mileageKm >= 0 ? { mileageKm: item.mileageKm } : {}) }] : [])
  },
  async saveListing(caseId, input, signal) {
    await request(caseId, 'research-market', input, signal)
  },
  async saveBinding(caseId, input, signal) {
    const result = await request(caseId, 'research-binding', input, signal) as { name?: unknown } | null
    return caseResearchBindingRecordName.parse(result?.name)
  },
}
