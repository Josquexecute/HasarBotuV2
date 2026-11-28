import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createFieldEdge, privateFieldWorker } from './field-portal-worker.mjs'

const origin = 'https://hasarbotu.pages.dev'
const upstream = 'https://desktop-efn2g33.tail276cda.ts.net'
const id = '11111111-1111-4111-8111-111111111111'
const request = (path, init = {}) => new Request(origin + path, init)

test('the standalone Worker build rejects a Pages URL or a different Worker hostname', () => {
  const script = fileURLToPath(new URL('../../scripts/build-field-edge.mjs', import.meta.url))
  for (const FIELD_PUBLIC_ORIGIN of [origin, 'https://other.account.workers.dev']) {
    const result = spawnSync(process.execPath, [script, '--private'], { encoding: 'utf8', env: {
      ...process.env, FIELD_PUBLIC_ORIGIN, FIELD_WORKER_NAME: 'field', FIELD_OFFICE_API_SERVICE_ID: id,
    } })
    assert.equal(result.status, 1, FIELD_PUBLIC_ORIGIN)
    assert.match(result.stderr, /workers\.dev hostname/, FIELD_PUBLIC_ORIGIN)
  }
})

test('private saha edge requires both bindings and uses only the declared HTTPS host', async () => {
  const calls = []
  const OFFICE_API = { fetch: async incoming => { calls.push(incoming.url); return new Response('{"status":"ok","service":"hasarbotu-api"}') } }
  const ASSETS = { fetch: async incoming => { calls.push(incoming.url); return new Response('<html>field</html>', { headers: { 'content-type': 'text/html' } }) } }
  const env = { PUBLIC_ORIGIN: origin, OFFICE_API, ASSETS }
  assert.equal((await privateFieldWorker.fetch(request('/saha'), { ...env, OFFICE_API: null })).status, 503)
  assert.equal((await privateFieldWorker.fetch(request('/saha'), { ...env, ASSETS: null })).status, 503)
  assert.equal((await privateFieldWorker.fetch(request('/saha'), { ...env, PUBLIC_ORIGIN: 'http://example.test' })).status, 503)
  assert.equal((await privateFieldWorker.fetch(new Request('https://preview.example.test/saha'), env)).status, 421)
  assert.equal((await privateFieldWorker.fetch(request('/api/v1/agent/jobs/claim'), env)).status, 404)
  assert.equal((await privateFieldWorker.fetch(request('/index.html'), env)).status, 404)
  assert.equal((await privateFieldWorker.fetch(request('/assets/field.js.map'), env)).status, 404)
  assert.deepEqual(calls, [])
  assert.equal(await (await privateFieldWorker.fetch(request('/saha'), env)).text(), '<html>field</html>')
  assert.equal((await privateFieldWorker.fetch(request('/field-health'), env)).status, 200)
  assert.deepEqual(calls, [origin + '/field.html', 'http://hasarbotu-api.internal/health'])
})

test('private saha passes only genuine edge identity and keeps callback, request, and cookie semantics', async () => {
  const calls = []
  const env = { PUBLIC_ORIGIN: origin, ASSETS: { fetch: async () => new Response('unexpected') },
    OFFICE_API: { fetch: async incoming => {
      calls.push(incoming.url)
      assert.equal(incoming.headers.get('x-forwarded-for'), '192.0.2.15')
      assert.equal(incoming.headers.get('authorization'), null)
      assert.equal(incoming.headers.get('cookie'), 'hb_session=synthetic')
      assert.equal(incoming.headers.get('origin'), null)
      assert.equal(incoming.redirect, 'manual')
      const headers = new Headers({ location: '/api/v1/google/result/field/login/success' })
      headers.append('set-cookie', 'hb_google_flow=synthetic; HttpOnly; SameSite=Strict; Path=/')
      return new Response(null, { status: 303, headers })
    } } }
  const incoming = request('/api/v1/google/callback?state=synthetic', { headers: {
    'cf-connecting-ip': '192.0.2.15', 'x-forwarded-for': '192.0.2.99', cookie: 'hb_session=synthetic', authorization: 'spoofed',
  } })
  Object.defineProperty(incoming, 'cf', { value: { colo: 'TEST' } })
  const response = await privateFieldWorker.fetch(incoming, env)
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), '/api/v1/google/result/field/login/success')
  assert.match(response.headers.getSetCookie()[0], /HttpOnly; SameSite=Strict; Path=\/; Secure$/)
  assert.deepEqual(calls, ['http://hasarbotu-api.internal/api/v1/google/callback?state=synthetic'])
})

test('blocks private routes and spoofed tailnet identity before any upstream request', async () => {
  let calls = 0
  const edge = createFieldEdge(async () => { calls++; return new Response('unexpected') })
  for (const path of ['/api/v1/users', '/api/v1/cases', '/api/v1/desktop-updates/latest', '/api/v1/agents', '/api/v1/field-agent/uploads/claim', '/health', '/.env', '/index.html', '/assets/%2e%2e%2f.env']) {
    assert.equal((await edge(request(path, { headers: { 'tailscale-user-login': 'spoof@example.test', 'x-agent-secret': 'synthetic' } }))).status, 404)
  }
  assert.equal(calls, 0)
})

test('rejects previews, foreign origins and missing write origins without rewriting them', async () => {
  let calls = 0
  const edge = createFieldEdge(async () => { calls++; return new Response('{}') })
  assert.equal((await edge(new Request('https://preview.hasarbotu.pages.dev/saha'))).status, 421)
  for (const value of [undefined, 'https://evil.test', 'https://hasarbotu.pages.dev.evil.test', 'null']) {
    assert.equal((await edge(request('/api/v1/auth/login', { method: 'POST', headers: value ? { origin: value } : {}, body: '{}' }))).status, 403)
  }
  assert.equal(calls, 0)
})

test('forwards only public credentials and translates a validated origin to the public Funnel', async () => {
  const edge = createFieldEdge(async (url, options) => {
    assert.equal(url.href, upstream + '/api/v1/auth/login')
    assert.equal(options.headers.get('origin'), upstream)
    assert.equal(options.headers.get('cookie'), 'hb_session=synthetic')
    for (const name of ['tailscale-user-login', 'x-agent-secret', 'authorization', 'x-forwarded-host', 'cf-access-jwt-assertion']) assert.equal(options.headers.get(name), null)
    assert.equal(new TextDecoder().decode(options.body), '{"rememberMe":false}')
    assert.equal(options.redirect, 'manual')
    assert.equal(options.cache, 'no-store')
    return new Response('{}')
  })
  assert.equal((await edge(request('/api/v1/auth/login', {
    method: 'POST', body: '{"rememberMe":false}', headers: {
      origin, cookie: 'hb_session=synthetic', 'content-type': 'application/json',
      'tailscale-user-login': 'spoof@example.test', 'x-agent-secret': 'synthetic', authorization: 'Bearer synthetic',
      'x-forwarded-host': 'evil.test', 'cf-access-jwt-assertion': 'synthetic',
    },
  }))).status, 200)
})

test('preserves separate cookies, session consent and expiry without foreign cookie domains', async () => {
  const headers = new Headers({ 'content-type': 'application/json' })
  headers.append('set-cookie', 'hb_session=synthetic; HttpOnly; Path=/; SameSite=Strict; Domain=desktop-efn2g33.tail276cda.ts.net')
  headers.append('set-cookie', 'hb_google_flow=synthetic; HttpOnly; Path=/; SameSite=Strict; Max-Age=600; Secure')
  const response = await createFieldEdge(async () => new Response('{}', { headers }))(request('/api/v1/auth/session'))
  const cookies = response.headers.getSetCookie()
  assert.equal(cookies.length, 2)
  assert.match(cookies[0], /HttpOnly/)
  assert.match(cookies[0], /SameSite=Strict/)
  assert.match(cookies[0], /; Secure/)
  assert.doesNotMatch(cookies[0], /Domain=|Max-Age=/)
  assert.match(cookies[1], /Max-Age=600; Secure$/)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
})

test('enforces real streamed body limits even without Content-Length and preserves exact chunk bytes', async () => {
  let calls = 0
  const bytes = Uint8Array.from({ length: 262144 }, (_, index) => index % 251)
  const edge = createFieldEdge(async (_url, options) => {
    calls++
    assert.deepEqual(options.body, bytes)
    return new Response('{"offset":262144}')
  })
  for (const [path, size, method] of [['/api/v1/auth/login', 65537, 'POST'], [`/api/v1/field/uploads/${id}/chunk`, 262145, 'PUT']]) {
    const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(size)); controller.close() } })
    assert.equal((await edge(request(path, { method, headers: { origin }, body, duplex: 'half' }))).status, 413)
  }
  assert.equal(calls, 0)
  assert.equal((await edge(request(`/api/v1/field/uploads/${id}/chunk`, { method: 'PUT', headers: { origin }, body: bytes }))).status, 200)
  assert.equal(calls, 1)
})

test('streams photo downloads unchanged and keeps browser protections on errors and assets', async () => {
  const bytes = Uint8Array.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 255, 217])
  const edge = createFieldEdge(async () => new Response(bytes, { headers: { 'content-type': 'image/jpeg', 'content-disposition': 'attachment; filename="HASAR 101.jpg"' } }))
  const response = await edge(request(`/api/v1/field/uploads/${id}/jpeg`))
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes)
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="HASAR 101.jpg"')
  for (const path of ['/saha', '/assets/field-123.js', '/brand/logo-mark.svg', '/unknown']) {
    const output = await edge(request(path))
    assert.match(output.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    assert.equal(output.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(output.headers.get('cache-control'), 'private, no-store')
  }
})

test('keeps Google flow and callback query intact and never follows upstream redirects', async () => {
  const edge = createFieldEdge(async (url) => {
    assert.equal(url.href, upstream + '/api/v1/google/callback?code=synthetic&state=synthetic')
    return new Response('<p>Complete</p>', { headers: { 'content-type': 'text/html' } })
  })
  assert.equal((await edge(request('/api/v1/google/callback?code=synthetic&state=synthetic'))).status, 200)
  const redirected = await createFieldEdge(async () => Response.redirect('https://evil.test/'))(request('/saha'))
  assert.equal(redirected.status, 502)
  assert.equal(redirected.headers.get('location'), null)
})

test('returns a deliberate unavailable error when the office cannot be reached', async () => {
  const response = await createFieldEdge(async () => { throw new TypeError('synthetic connection failure') })(request('/saha'))
  assert.equal(response.status, 502)
  assert.deepEqual(await response.json(), { code: 'office_unavailable' })
})

test('relays only clean local Google result redirects and preserves their no-referrer policy', async () => {
  const path = '/api/v1/google/result/field/login/success'
  const edge = createFieldEdge(async () => new Response(null, { status: 303, headers: { location: path, 'referrer-policy': 'no-referrer' } }))
  const response = await edge(request('/api/v1/google/callback?code=synthetic&state=synthetic'))
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), path)
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  for (const location of ['https://evil.test' + path, '//evil.test' + path, path + '?code=private', path + '#state', '/api/v1/users']) {
    const rejected = await createFieldEdge(async () => new Response(null, { status: 303, headers: { location } }))(request('/api/v1/google/callback'))
    assert.equal(rejected.status, 502)
    assert.equal(rejected.headers.get('location'), null)
  }
  assert.equal((await edge(request('/saha'))).status, 502)
  const page = await createFieldEdge(async () => new Response('result', { headers: { 'referrer-policy': 'no-referrer' } }))(request(path))
  assert.equal(page.status, 200)
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
})

test('the alternate Workers address requires its own exact Origin and uses the same restricted proxy', async () => {
  const workerOrigin = 'https://hasarbotu.profaruk1.workers.dev'
  let calls = 0
  const edge = createFieldEdge(async (_url, options) => { calls++; assert.equal(options.headers.get('origin'), upstream); return new Response('{}') })
  assert.equal((await edge(new Request(workerOrigin + '/api/v1/auth/login', { method: 'POST', headers: { origin }, body: '{}' }))).status, 403)
  assert.equal(calls, 0)
  assert.equal((await edge(new Request(workerOrigin + '/api/v1/auth/login', { method: 'POST', headers: { origin: workerOrigin }, body: '{}' }))).status, 200)
  assert.equal(calls, 1)
  assert.equal((await edge(new Request(workerOrigin + '/api/v1/users'))).status, 404)
})
