import { trafficValueLossPartCatalogResponseSchema, valueLossApplicationsRoute, valueLossCalculatorResponseSchema, valueLossCalculatorSavedResponseSchema, type ValueLossCalculatorSaved, type ValueLossCalculatorRequest, type ValueLossCalculatorResponse } from '@hasarbotu/contracts'
import { createHttpTrafficValueLossAdapter, TrafficValueLossError, type TrafficValueLossVersionRecord, type TrafficValueLossPartCatalogRecord, type TrafficValueLossEvidenceRecord } from './trafficValueLossPort'

export type CalculatorSavedInput = TrafficValueLossVersionRecord['input'] & {
  readonly historyEvidence?: readonly TrafficValueLossEvidenceRecord[]
  readonly partLabels?: Readonly<Record<string, string>>
}

export interface ValueLossCalculatorPort {
  load(caseId: string): Promise<CalculatorSavedInput | null>
  loadCalculation?(caseId: string): Promise<ValueLossCalculatorSaved | null>
  catalog(caseId: string, group: TrafficValueLossPartCatalogRecord['vehicleGroupCode']): Promise<TrafficValueLossPartCatalogRecord>
  preview(caseId: string, input: ValueLossCalculatorRequest, signal?: AbortSignal): Promise<ValueLossCalculatorResponse>
  calculate(caseId: string, input: ValueLossCalculatorRequest): Promise<ValueLossCalculatorResponse>
}

export const applicationValueLossCalculatorPort: ValueLossCalculatorPort = {
  async load() { return null },
  async loadCalculation(id) {
    return (await applicationCalculationRequest(id, '', valueLossCalculatorSavedResponseSchema)).calculation
  },
  catalog: (id, group) => applicationCalculationRequest(id,
    '/catalog?vehicleGroupCode=' + encodeURIComponent(group), trafficValueLossPartCatalogResponseSchema),
  preview: (id, input, signal) => applicationCalculationRequest(id, '/preview', valueLossCalculatorResponseSchema, input, signal),
  calculate: (id, input) => applicationCalculationRequest(id, '', valueLossCalculatorResponseSchema, input),
}

async function applicationCalculationRequest<T>(id: string, suffix: string, schema: { parse: (value: unknown) => T },
  input?: ValueLossCalculatorRequest, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await fetch(valueLossApplicationsRoute + '/' + encodeURIComponent(id) + '/calculation' + suffix, {
      credentials: 'same-origin', cache: 'no-store', signal,
      ...(input ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) } : {}),
    })
  } catch {
    throw new TrafficValueLossError('unavailable', 'Calculator unavailable')
  }
  if (!response.ok) throw new TrafficValueLossError(response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden'
    : response.status === 400 ? 'validation' : response.status === 404 ? 'not_found' : 'unavailable', 'Calculator request failed')
  try { return schema.parse(await response.json()) }
  catch { throw new TrafficValueLossError('unavailable', 'Invalid calculator response') }
}

export function createHttpValueLossCalculatorAdapter(options: { readonly fetchImpl?: typeof fetch; readonly baseUrl?: string } = {}): ValueLossCalculatorPort {
  const legacy = createHttpTrafficValueLossAdapter(options)
  const postCalculation = async (caseId: string, input: ValueLossCalculatorRequest, suffix: string, signal?: AbortSignal) => {
    let response: Response
    try {
      response = await (options.fetchImpl ?? fetch)(`${options.baseUrl ?? ''}/api/v1/cases/${encodeURIComponent(caseId)}/traffic-value-loss/calculate${suffix}`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(input), signal })
    } catch { throw new TrafficValueLossError('unavailable', 'Calculator unavailable') }
    if (!response.ok) throw new TrafficValueLossError(response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden' : response.status === 400 ? 'validation' : response.status === 404 ? 'not_found' : 'unavailable', 'Calculator request failed')
    try { return valueLossCalculatorResponseSchema.parse(await response.json()) }
    catch { throw new TrafficValueLossError('unavailable', 'Invalid calculator response') }
  }
  return {
    async loadCalculation(caseId) {
      let response: Response
      try {
        response = await (options.fetchImpl ?? fetch)(`${options.baseUrl ?? ''}/api/v1/cases/${encodeURIComponent(caseId)}/traffic-value-loss/calculate?details=1`, { credentials: 'include', headers: { accept: 'application/json' } })
      } catch { throw new TrafficValueLossError('unavailable', 'Saved calculator unavailable') }
      if (!response.ok) throw new TrafficValueLossError(response.status === 401 ? 'unauthorized' : response.status === 403 ? 'forbidden' : response.status === 404 ? 'not_found' : 'unavailable', 'Saved calculator request failed')
      try { return valueLossCalculatorSavedResponseSchema.parse(await response.json()).calculation }
      catch { throw new TrafficValueLossError('unavailable', 'Invalid saved calculator response') }
    },
    async load(caseId) {
      const { assessment } = await legacy.load(caseId)
      if (!assessment) return null
      const version = assessment.currentVersion
      return { ...version.input, historyEvidence: version.evidence, partLabels: Object.fromEntries((version.evaluation.partBreakdown ?? []).map(part => [part.stableRuleId, part.sourceLabel])) }
    },
    async catalog(caseId, group) { return legacy.partCatalog!(caseId, group) },
    preview: (caseId, input, signal) => postCalculation(caseId, input, '/preview', signal),
    calculate: (caseId, input) => postCalculation(caseId, input, '?details=1'),
  }
}
