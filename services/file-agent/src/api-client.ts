import {
  AGENT_CLAIM_ROUTE,
  AGENT_ID_HEADER,
  AGENT_JOB_HEARTBEAT_ROUTE,
  AGENT_JOB_RESULT_ROUTE,
  AGENT_JOB_EXTRACTION_CHUNKS_ROUTE,
  AGENT_JOB_OCR_CHUNKS_ROUTE,
  AGENT_LIFECYCLE_UNLOCK_HEADER,
  AGENT_SECRET_HEADER,
  claimResponseSchema,
  heartbeatResponseSchema,
  jobResultResponseSchema,
  pdfExtractionChunkResponseSchema,
  policyOcrChunkResponseSchema,
  type ClaimedJob,
  type JobResultRequestInput,
  type JobResultResponse,
  type PdfExtractionChunkRequest,
  type PolicyOcrChunkRequest,
  type HeartbeatResponse,
} from '@hasarbotu/contracts'

/**
 * File Agent API istemcisi (Paket 14). Agent YALNIZ API üzerinden çalışır;
 * doğrudan DB'ye yazmaz. Kimlik başlıkları her istekte gönderilir; ham secret
 * loglanmaz. Yanıtlar contracts şemalarıyla doğrulanır.
 */
export class AgentApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'AgentApiError'
    this.status = status
  }
}

export interface AgentApiClientOptions {
  readonly baseUrl: string
  readonly agentId: string
  readonly secret: string
  readonly fetchImpl?: typeof fetch
  readonly requestTimeoutMs?: number
}

export function createAgentApiClient(options: AgentApiClientOptions) {
  const fetchImpl = options.fetchImpl ?? fetch
  const authHeaders = { [AGENT_ID_HEADER]: options.agentId, [AGENT_SECRET_HEADER]: options.secret }
  const url = (route: string): string => `${options.baseUrl}${route}`
  const request = async (route: string, init: RequestInit): Promise<Response> => {
    try {
      return await fetchImpl(url(route), {
        ...init,
        // Custom agent headers are not stripped by fetch on cross-origin redirects.
        redirect: 'error',
        signal: init.signal ?? AbortSignal.timeout(options.requestTimeoutMs ?? 30_000),
      })
    } catch {
      throw new AgentApiError(0, 'API request failed')
    }
  }

  return {
    /** Sıradaki işi kilitler; uygun iş yoksa null. */
    async claim(): Promise<ClaimedJob | null> {
      const response = await request(AGENT_CLAIM_ROUTE, {
        method: 'POST',
        headers: { ...authHeaders, accept: 'application/json', ...(process.platform === 'win32' ? { [AGENT_LIFECYCLE_UNLOCK_HEADER]: '1' } : {}) },
      })
      if (!response.ok) throw new AgentApiError(response.status, 'claim failed')
      return claimResponseSchema.parse(await response.json()).job
    },

    /** Lease uzatır. 409 (lease kaybı) sessizce false döner. */
    async heartbeat(jobId: string, phase?: 'applying' | 'verifying' | 'cleanup' | 'rendering' | 'preprocessing' | 'recognizing' | 'normalizing' | 'validating' | 'ocr'): Promise<HeartbeatResponse | false> {
      const response = await request(AGENT_JOB_HEARTBEAT_ROUTE.replace(':jobId', encodeURIComponent(jobId)), {
        signal: AbortSignal.timeout(10_000),
        method: 'POST',
        headers: { ...authHeaders, accept: 'application/json', ...(phase === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(phase === undefined ? {} : { body: JSON.stringify({ phase }) }),
      })
      if (response.status === 409) return false
      if (!response.ok) throw new AgentApiError(response.status, 'heartbeat failed')
      return heartbeatResponseSchema.parse(await response.json())
    },

    /** Sonuç bildirir (idempotent). */
    async reportResult(jobId: string, result: JobResultRequestInput): Promise<JobResultResponse> {
      const response = await request(AGENT_JOB_RESULT_ROUTE.replace(':jobId', encodeURIComponent(jobId)), {
        method: 'POST',
        headers: { ...authHeaders, accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(result),
      })
      if (!response.ok) throw new AgentApiError(response.status, 'result report failed')
      return jobResultResponseSchema.parse(await response.json())
    },

    /** Bounded page chunk; server re-normalizes and validates before append. */
    async reportExtractionChunk(jobId: string, chunk: PdfExtractionChunkRequest): Promise<void> {
      const response = await request(AGENT_JOB_EXTRACTION_CHUNKS_ROUTE.replace(':jobId', encodeURIComponent(jobId)), {
        method: 'POST',
        headers: { ...authHeaders, accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(chunk),
      })
      if (!response.ok) throw new AgentApiError(response.status, 'extraction chunk report failed')
      pdfExtractionChunkResponseSchema.parse(await response.json())
    },

    /** Offline OCR page chunk; text and geometry are contract-validated server-side. */
    async reportPolicyOcrChunk(jobId: string, chunk: PolicyOcrChunkRequest): Promise<void> {
      const response = await request(AGENT_JOB_OCR_CHUNKS_ROUTE.replace(':jobId', encodeURIComponent(jobId)), {
        method: 'POST',
        headers: { ...authHeaders, accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(chunk),
      })
      if (!response.ok) throw new AgentApiError(response.status, 'OCR chunk report failed')
      policyOcrChunkResponseSchema.parse(await response.json())
    },
  }
}

export type AgentApiClient = ReturnType<typeof createAgentApiClient>
