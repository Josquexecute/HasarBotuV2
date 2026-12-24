import type { CaseReferenceDataPort, CaseReferenceWorkspace, ServiceAgreementEvaluationRecord, ServiceReferenceQuery } from './ports'

export type ReferenceDataErrorKind = 'unauthorized' | 'unavailable'

export class ReferenceDataError extends Error {
  readonly kind: ReferenceDataErrorKind
  constructor(kind: ReferenceDataErrorKind, message: string) {
    super(message)
    this.name = 'ReferenceDataError'
    this.kind = kind
  }
}

interface ReferenceAdapterOptions {
  readonly baseUrl?: string
  readonly fetchImpl?: typeof fetch
  readonly headers?: Readonly<Record<string, string>>
}

async function fetchList(fetchImpl: typeof fetch, url: string, headers: Readonly<Record<string, string>>): Promise<unknown[]> {
  let response: Response
  try {
    response = await fetchImpl(url, { credentials: 'include', headers: { accept: 'application/json', ...headers } })
  } catch {
    throw new ReferenceDataError('unavailable', 'reference endpoint unreachable')
  }
  if (response.status === 401) throw new ReferenceDataError('unauthorized', 'session required')
  if (!response.ok) throw new ReferenceDataError('unavailable', `reference endpoint HTTP ${response.status}`)
  const body = await response.json() as { items?: unknown[] }
  if (!Array.isArray(body.items)) throw new ReferenceDataError('unavailable', 'invalid reference response')
  return body.items
}

function objectWithKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    Object.keys(value).sort().join('|') === [...keys].sort().join('|')
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function parseNamed(items: readonly unknown[]): CaseReferenceWorkspace['insurers'] {
  return items.map((item) => {
    if (!objectWithKeys(item, ['id', 'name']) || !nonEmpty(item.id) || !nonEmpty(item.name)) {
      throw new ReferenceDataError('unavailable', 'invalid named reference response')
    }
    return { id: item.id, name: item.name }
  })
}

function parseUsers(items: readonly unknown[]): CaseReferenceWorkspace['users'] {
  return items.map((item) => {
    if (!(objectWithKeys(item, ['id', 'displayName']) || objectWithKeys(item, ['id', 'displayName', 'roles'])) || !nonEmpty(item.id) || !nonEmpty(item.displayName) ||
      ('roles' in item && (!Array.isArray(item.roles) || !item.roles.every((role) => typeof role === 'string' && ['admin','expert','case_manager','secretary','accounting','read_only'].includes(role))))) {
      throw new ReferenceDataError('unavailable', 'invalid user reference response')
    }
    return { id: item.id, displayName: item.displayName, ...('roles' in item ? { roles: item.roles as string[] } : {}) }
  })
}

function parseServices(items: readonly unknown[]): CaseReferenceWorkspace['services'] {
  return items.map((item) => {
    if (!objectWithKeys(item, ['id', 'name', 'serviceType', 'isActive', 'agreement', ...(typeof (item as Record<string, unknown>)?.phone === 'undefined' ? [] : ['phone']), ...(typeof (item as Record<string, unknown>)?.address === 'undefined' ? [] : ['address'])]) || !nonEmpty(item.id) || !nonEmpty(item.name) ||
      (item.phone !== undefined && item.phone !== null && typeof item.phone !== 'string') || !isServiceType(item.serviceType) || typeof item.isActive !== 'boolean') {
      throw new ReferenceDataError('unavailable', 'invalid service reference response')
    }
    if (item.address !== undefined && item.address !== null && (typeof item.address !== 'string' || item.address.length > 500)) throw new ReferenceDataError('unavailable', 'invalid service address')
    return { id: item.id, name: item.name, ...(item.phone === undefined ? {} : { phone: item.phone as string | null }), ...(item.address === undefined ? {} : { address: item.address as string | null }), serviceType: item.serviceType, isActive: item.isActive, agreement: parseAgreement(item.agreement) }
  })
}

function isServiceType(value: unknown): value is CaseReferenceWorkspace['services'][number]['serviceType'] {
  return value === 'authorized' || value === 'private' || value === 'glass' || value === 'mobile' || value === 'other'
}

function parseAgreement(value: unknown): ServiceAgreementEvaluationRecord {
  const keys = ['status', 'agreementStatus', 'serviceType', 'operation', 'evaluationDate', 'dateSource', 'isAuthorized',
    'isInsurerAgreed', 'reason', 'ruleVersion', 'matchedAgreementIds', 'requiresHumanReview'] as const
  if (!objectWithKeys(value, keys) || !isServiceType(value.serviceType)
    || !['eligible', 'not_eligible', 'control_required'].includes(String(value.status))
    || !['agreed', 'not_agreed', 'control_required'].includes(String(value.agreementStatus))
    || !['closure_documents', 'deductible_assessment', 'policy_assessment', 'repair_authorization'].includes(String(value.operation))
    || (value.evaluationDate !== null && typeof value.evaluationDate !== 'string')
    || (value.dateSource !== 'loss_date' && value.dateSource !== 'policy_date')
    || typeof value.isAuthorized !== 'boolean'
    || (value.isInsurerAgreed !== null && typeof value.isInsurerAgreed !== 'boolean')
    || !nonEmpty(value.reason) || !nonEmpty(value.ruleVersion)
    || !Array.isArray(value.matchedAgreementIds) || !value.matchedAgreementIds.every(nonEmpty)
    || typeof value.requiresHumanReview !== 'boolean') {
    throw new ReferenceDataError('unavailable', 'invalid service agreement response')
  }
  return value as unknown as ServiceAgreementEvaluationRecord
}

export function createHttpReferenceDataAdapter(options: ReferenceAdapterOptions = {}): CaseReferenceDataPort {
  const baseUrl = options.baseUrl ?? ''
  const fetchImpl = options.fetchImpl ?? fetch
  const headers = options.headers ?? {}
  return {
    async getCaseReferences(query: ServiceReferenceQuery = {}): Promise<CaseReferenceWorkspace> {
      const serviceQuery = new URLSearchParams({ includeContacts: 'true', includeAddresses: 'true' })
      if (query.insurerId !== undefined) serviceQuery.set('insurerId', query.insurerId)
      if (query.evaluationDate !== undefined) serviceQuery.set('evaluationDate', query.evaluationDate)
      serviceQuery.set('dateSource', query.dateSource ?? 'loss_date')
      serviceQuery.set('operation', query.operation ?? 'closure_documents')
      const [insurers, services, users, experts, contactNames] = await Promise.all([
        fetchList(fetchImpl, `${baseUrl}/api/v1/references/insurers${query.includeUsedInsurers ? '?includeUsed=true' : ''}`, headers),
        fetchList(fetchImpl, `${baseUrl}/api/v1/references/services?${serviceQuery.toString()}`, headers),
        fetchList(fetchImpl, `${baseUrl}/api/v1/references/users?includeRoles=true`, headers),
        fetchList(fetchImpl, `${baseUrl}/api/v1/references/experts`, headers),
        query.includeUnlinkedNames ? fetchList(fetchImpl, `${baseUrl}/api/v1/references/service-contact-names`, headers) : Promise.resolve(undefined),
      ])
      return {
        ...(contactNames === undefined ? {} : { serviceContactNames: contactNames.map(item => {
          if (!objectWithKeys(item, ['name']) || !nonEmpty(item.name) || item.name.length > 500) throw new ReferenceDataError('unavailable', 'invalid service contact name')
          return item.name
        }) }),
        insurers: parseNamed(insurers),
        services: parseServices(services),
        users: parseUsers(users),
        experts: parseUsers(experts),
      }
    },
  }
}
