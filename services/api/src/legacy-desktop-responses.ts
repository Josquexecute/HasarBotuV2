import type { FastifyInstance } from 'fastify'
import { ASSISTANT_CHARACTER_HEADER } from '@hasarbotu/contracts'

/** Packaged Electron supplies the product/version token for wire negotiation. */
function desktopVersion(userAgent: string | undefined) {
  if (!userAgent || !/\bElectron\/\d+\./.test(userAgent)) return undefined
  const version = /(?:^|\s)(?:HasarBotu|@hasarbotu\/desktop)\/(\d+)\.(\d+)\.(\d+)(?=\s|$)/.exec(userAgent)
  return version ? { major: Number(version[1]), minor: Number(version[2]), patch: Number(version[3]) } : undefined
}

export function isLegacyDesktop(userAgent: string | undefined, maxPatch = 72): boolean {
  const version = desktopVersion(userAgent)
  return !!version && version.major === 0 && (version.minor === 0 || version.minor === 1 && version.patch <= maxPatch)
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function omit(value: unknown, field: string): unknown {
  if (!object(value) || !Object.hasOwn(value, field)) return value
  const copy = { ...value }
  delete copy[field]
  return copy
}
function legacyLifecycle(value: unknown): unknown {
  return object(value) ? { ...value, linkedFileOperation: omit(value.linkedFileOperation, 'fileLock') } : value
}

function varyBy(reply: { getHeader(name: string): unknown; header(name: string, value: string): unknown }, field: string) {
  const vary = String(reply.getHeader('vary') ?? '').split(',').map(value => value.trim()).filter(Boolean)
  if (!vary.includes('*') && !vary.some(value => value.toLowerCase() === field.toLowerCase())) reply.header('Vary', [...vary, field].join(', '))
}

/** Only new fields at their DTO paths are removed; arbitrary audit/user data stays intact. */
export function legacyDesktopResponse(route: string, payload: unknown): unknown {
  if (!object(payload)) return payload
  if (route === '/api/v1/me/assistant-appearance') return { ...payload, appearance: omit(payload.appearance, 'customImage') }
  if (!route.startsWith('/api/v1/cases') && !route.startsWith('/api/v1/eksist')) return payload
  let result = payload
  if (object(payload.case)) result = { ...result, case: omit(payload.case, 'transmission') }
  if (route === '/api/v1/cases' && Array.isArray(payload.items)) result = { ...result, items: payload.items.map(item => omit(item, 'transmission')) }
  if (route.endsWith('/vehicle-profile')) {
    result = { ...result, current: omit(payload.current, 'transmission'), history: Array.isArray(payload.history) ? payload.history.map(item => omit(item, 'transmission')) : payload.history }
    result = omit(result, 'transmission') as Record<string, unknown>
  }
  if ((route.includes('/file-operations') || route.endsWith('/workspace-month-plan')) && object(payload.operation)) result = { ...result, operation: omit(payload.operation, 'fileLock') }
  if (route.includes('/lifecycle')) {
    if (object(payload.operation)) result = { ...result, operation: legacyLifecycle(payload.operation) }
    if (Array.isArray(payload.items)) result = { ...result, items: payload.items.map(legacyLifecycle) }
  }
  return result
}

export function registerLegacyDesktopResponses(app: FastifyInstance): void {
  app.addHook('preSerialization', async (request, reply, payload) => {
    const route = request.routeOptions.url ?? ''
    if (reply.statusCode >= 400 || !(route.startsWith('/api/v1/cases') || route.startsWith('/api/v1/eksist') || route === '/api/v1/me/assistant-appearance')) return payload
    if (route === '/api/v1/me/assistant-appearance' && object(payload) && object(payload.appearance)) {
      let appearance: unknown = payload.appearance
      const capability = request.headers[ASSISTANT_CHARACTER_HEADER]
      const userAgent = request.headers['user-agent']
      // Desktop 0.1.115 introduced Kedi; older edges can drop the capability header.
      const hasCharacter = capability === '1' || (capability === undefined && !!desktopVersion(userAgent) && !isLegacyDesktop(userAgent, 114))
      varyBy(reply, ASSISTANT_CHARACTER_HEADER)
      varyBy(reply, 'User-Agent')
      if (!hasCharacter) appearance = omit(omit(appearance, 'character'), 'catCoat')
      if (Object.hasOwn(payload.appearance, 'eyeColor')) {
        if (isLegacyDesktop(userAgent, 76)) appearance = omit(appearance, 'eyeColor')
      }
      payload = { ...payload, appearance }
    }
    const legacy = legacyDesktopResponse(route, payload)
    if (legacy === payload) return payload
    varyBy(reply, 'User-Agent')
    return isLegacyDesktop(request.headers['user-agent']) ? legacy : payload
  })
}
