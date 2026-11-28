import { allowedFieldApi, fieldAssetPath, isGoogleResultRedirect } from '../../scripts/field-portal-routes.mjs'

const publicOrigins = new Set(['https://hasarbotu.pages.dev', 'https://hasarbotu.profaruk1.workers.dev'])
const upstreamOrigin = 'https://desktop-efn2g33.tail276cda.ts.net'
const securityHeaders = {
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
  'permissions-policy': 'camera=(self), microphone=(), geolocation=()',
  'strict-transport-security': 'max-age=31536000',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
}

const reject = (status, code) => new Response(JSON.stringify({ code }), {
  status, headers: { ...securityHeaders, 'content-type': 'application/json; charset=utf-8' },
})

async function readLimitedBody(request, limit) {
  if (!request.body) return undefined
  const reader = request.body.getReader(), chunks = []
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > limit) { await reader.cancel(); return null }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const body = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength }
  return body
}

export function createFieldEdge(fetchUpstream = fetch, privateBindings) {
  return async function handle(request) {
    const url = new URL(request.url), method = request.method
    // Preview hosts must never issue production session cookies.
    if (privateBindings ? url.origin !== privateBindings.origin : !publicOrigins.has(url.origin)) return reject(421, 'unexpected_host')
    const publicOrigin = url.origin
    const api = url.pathname.startsWith('/api/')
    const asset = fieldAssetPath.test(url.pathname)
    const page = ['/', '/saha', '/saha/', '/field.html', '/field-health', '/brand/logo-mark.svg'].includes(url.pathname)
    if (api ? !allowedFieldApi(method, url.pathname) : !(['GET', 'HEAD'].includes(method) && (page || asset))) return reject(404, 'not_found')
    if (!['GET', 'HEAD'].includes(method) && request.headers.get('origin') !== publicOrigin) return reject(403, 'origin_required')
    const limit = url.pathname.endsWith('/chunk') ? 262144 : 65536
    const length = request.headers.get('content-length')
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit)) return reject(413, 'payload_too_large')
    try {
      const body = await readLimitedBody(request, limit)
      if (body === null) return reject(413, 'payload_too_large')
      // Never forward identity, agent, authorization or arbitrary proxy headers.
      const headers = new Headers({ 'accept-encoding': 'identity' })
      for (const name of ['accept', 'content-type', 'cookie']) {
        const value = request.headers.get(name)
        if (value !== null && (!privateBindings || api || name !== 'cookie')) headers.set(name, value)
      }
      let incoming
      if (privateBindings) {
        if (api || url.pathname === '/field-health') {
          const ip = request.cf && request.headers.get('cf-connecting-ip')
          if (ip) headers.set('x-forwarded-for', ip)
          const path = api ? url.pathname + url.search : '/health'
          incoming = await privateBindings.office.fetch(new Request('http://hasarbotu-api.internal' + path,
            { method: api ? method : 'GET', headers, ...(body !== undefined ? { body } : {}), redirect: 'manual', signal: request.signal }))
          if (!api) {
            const health = await incoming.json()
            if (!incoming.ok || health?.service !== 'hasarbotu-api' || health.status !== 'ok') return reject(503, 'office_unavailable')
            return new Response(method === 'HEAD' ? null : '{"status":"ok"}', { headers: { ...securityHeaders, 'content-type': 'application/json; charset=utf-8' } })
          }
        } else {
          const path = asset || url.pathname === '/brand/logo-mark.svg' ? url.pathname : '/field.html'
          incoming = await privateBindings.assets.fetch(new Request(publicOrigin + path, { method, redirect: 'manual' }))
        }
      } else {
        if (!['GET', 'HEAD'].includes(method)) headers.set('origin', upstreamOrigin)
        const target = new URL(url.pathname + url.search, upstreamOrigin)
        incoming = await fetchUpstream(target, { method, headers, body, redirect: 'manual', cache: 'no-store' })
      }
      if (incoming.status >= 300 && incoming.status < 400) {
        if (!isGoogleResultRedirect(method, url.pathname, incoming.status, incoming.headers.get('location'))) {
          await incoming.body?.cancel()
          return reject(502, 'unexpected_redirect')
        }
      }
      const outgoing = new Headers(securityHeaders)
      if (privateBindings && asset && incoming.ok) outgoing.set('cache-control', 'public, max-age=31536000, immutable')
      for (const name of ['content-type', 'content-disposition', 'retry-after', 'content-security-policy', 'content-encoding', 'referrer-policy']) {
        const value = incoming.headers.get(name)
        if (value !== null) outgoing.set(name, value)
      }
      if (incoming.status === 303) outgoing.set('location', incoming.headers.get('location'))
      const cookies = typeof incoming.headers.getAll === 'function'
        ? incoming.headers.getAll('set-cookie') : incoming.headers.getSetCookie()
      for (const cookie of cookies) {
        // Keep cookies host-only on the branded address, preserving consent and expiry.
        const hostOnly = cookie.replace(/;\s*Domain=[^;]*/giu, '')
        outgoing.append('set-cookie', /;\s*Secure(?:;|$)/iu.test(hostOnly) ? hostOnly : `${hostOnly}; Secure`)
      }
      return new Response(method === 'HEAD' ? null : incoming.body, {
        status: incoming.status, headers: outgoing, encodeBody: 'manual',
      })
    } catch {
      return reject(502, 'office_unavailable')
    }
  }
}

export default { fetch: createFieldEdge() }

export const privateFieldWorker = {
  fetch(request, env) {
    const origin = URL.parse(env?.PUBLIC_ORIGIN)
    if (!env?.OFFICE_API?.fetch || !env.ASSETS?.fetch || origin?.protocol !== 'https:' || origin.origin !== env.PUBLIC_ORIGIN) {
      return reject(503, 'office_not_configured')
    }
    return createFieldEdge(undefined, { origin: origin.origin, office: env.OFFICE_API, assets: env.ASSETS })(request)
  },
}
