import { trackingSnapshotSchema, type TramerCommand } from '@hasarbotu/contracts'

export class TrackingHttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function trackingRequest(path: string, body?: unknown, signal?: AbortSignal, headers?: Record<string, string>): Promise<unknown> {
  const response = await fetch(`/api/v1/${path}`, { credentials: 'include', ...(signal ? { signal } : {}), ...(headers ? { headers } : {}),
    ...(body === undefined ? {} : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }) })
  if (!response.ok) {
    let message = 'Takip servisine ulaşılamadı.'
    try {
      const result = await response.json() as { error?: string | { message?: string } }
      if (typeof result.error === 'string') message = result.error
      else if (result.error?.message) message = result.error.message
    } catch { /* Transport errors may have no JSON body. */ }
    throw new TrackingHttpError(response.status, message)
  }
  return response.status === 204 ? undefined : response.json()
}
export const loadTracking = async (caseId?: string, signal?: AbortSignal,includeCompleted = false) => {
  const query = new URLSearchParams({ ...(caseId ? { caseId } : {}),...(includeCompleted ? { includeCompleted: 'true',includeNotifications: 'false' } : {}) })
  return trackingSnapshotSchema.parse(await trackingRequest(`tracking${query.size ? `?${query}` : ''}`,undefined,signal))
}
export const commandTramer = (caseId: string,body: TramerCommand) => trackingRequest(`tracking/cases/${encodeURIComponent(caseId)}/tramer`,body)
