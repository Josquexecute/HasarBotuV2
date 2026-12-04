import { expect, it } from 'vitest'
import { buildApp } from '../src/index.js'
import type pg from 'pg'

it('requires a session before accepting diagnostics or exposing operational data', async () => {
  const app = buildApp({ loggerEnabled: false, auth: { pool: {} as pg.Pool, cookieSecure: false } })
  try {
    for (const path of ['clients', 'reports', 'health']) {
      const result = await app.inject({ url: '/api/v1/administration/diagnostics/' + path })
      expect(result.statusCode).toBe(401)
    }
    for (const path of ['heartbeat', 'reports']) {
      const result = await app.inject({ method: 'POST', url: '/api/v1/diagnostics/' + path, payload: {} })
      expect(result.statusCode).toBe(401)
    }
  } finally {
    await app.close()
  }
})

it.runIf(Boolean(process.env.TEST_DATABASE_URL))('isolates diagnostics by organization and deduplicates retries in PostgreSQL', async () => {
  const { assertTestDatabaseUrl,createDatabasePool,runMigrations,uuidv7 } = await import('@hasarbotu/database')
  const { hashPassword } = await import('../src/index.js')
  const config = assertTestDatabaseUrl(process.env.TEST_DATABASE_URL!)
  const pool = createDatabasePool({ config })
  const app = buildApp({ loggerEnabled: false,auth: { pool,cookieSecure: false } })
  const id = uuidv7()
  const clientId = uuidv7()
  const password = 'diagnostic-synthetic-test'
  const post = (path: string,payload: object,cookie?: string) => app.inject({
    method: 'POST',url: '/api/v1/'+path,payload,...(cookie ? { headers: { cookie } } : {}),
  })
  const get = (path: string,cookie: string) => app.inject({ url: '/api/v1/'+path,headers: { cookie } })
  try {
    await runMigrations({ databaseUrl: config.url,quiet: true })
    async function addUser(organizationId: string,role: string) {
      const user = uuidv7(),email = user+'@test.example'
      await pool.query('INSERT INTO users(id,organization_id,email,display_name,password_hash) VALUES($1,$2,$3,$4,$5)',
        [user,organizationId,email,role,await hashPassword(password)])
      await pool.query('INSERT INTO user_roles(user_id,role_id) SELECT $1,id FROM roles WHERE code=$2',[user,role])
      const login = await post('auth/login',{ email,password })
      expect(login.statusCode).toBe(200)
      return { user,cookie: String(login.headers['set-cookie']).split(';')[0]! }
    }
    const org = uuidv7(),foreignOrg = uuidv7()
    await pool.query('INSERT INTO organizations(id,code,name) VALUES($1,$1::uuid::text,$1::uuid::text),($2,$2::uuid::text,$2::uuid::text)',[org,foreignOrg])
    const { user,cookie: owner } = await addUser(org,'case_manager')
    const { cookie: admin } = await addUser(org,'admin'), { cookie: foreign } = await addUser(foreignOrg,'admin')
    const proof = 'a'.repeat(64)
    const heartbeat = { id: clientId,owner: org+':'+user,proof,computer: 'SYNTHETIC-PC',os: 'win32',runningVersion: '0.1.116',installedVersion: null,commit: null,uptimeSeconds: 1,updateState: 'checking' }
    expect((await post('diagnostics/heartbeat',heartbeat,owner)).statusCode).toBe(204)
    expect((await post('diagnostics/heartbeat',{ ...heartbeat,updateState: 'error' },owner)).statusCode).toBe(204)
    expect((await get('administration/diagnostics/clients',owner)).statusCode).toBe(403)
    const clients = (await get('administration/diagnostics/clients',admin)).json().items
    expect(clients).toHaveLength(1)
    expect(clients[0].updateHistory).toEqual([expect.objectContaining({ state: 'error' }),expect.objectContaining({ state: 'checking' })])
    expect((await get('administration/diagnostics/clients',foreign)).json().items).toEqual([])
    const { createCanvas } = await import('@napi-rs/canvas')
    const screenshot = (await createCanvas(16,16).encode('png')).toString('base64')
    const data = {
      id,clientId,owner: org+':'+user,proof,screenshot,screenshotApproved: true,category: 'workflow',description: '34 TEST 777, 0555 123 45 67; token secret',
      technical: { version: '0.1.116',commit: null,occurredAt: new Date().toISOString(),screen: 'workspace',incident: { source: 'manual',code: 'user-report' },events: [],memoryBytes: null,online: true },
    }
    expect((await post('diagnostics/reports',data,owner)).json()).toEqual({ id,state: 'new',screenshotSaved: true })
    expect((await post('diagnostics/reports',data,owner)).json()).toEqual({ id,state: 'new',screenshotSaved: true })
    expect((await get('diagnostics/reports',owner)).json().items).toHaveLength(1)
    expect((await get('diagnostics/reports',admin)).json().items).toEqual([])
    expect((await get('administration/diagnostics/reports/'+id,foreign)).statusCode).toBe(404)
    const detail = (await get('administration/diagnostics/reports/'+id,admin)).json()
    expect(detail.description).toBe('[plaka], [numara]; [gizli]')
    expect(detail.hasScreenshot).toBe(true)
    const imagePath = 'administration/diagnostics/reports/'+id+'/screenshot'
    expect((await get(imagePath,foreign)).statusCode).toBe(404)
    expect((await get(imagePath,admin)).headers['content-type']).toBe('image/png')
    expect((await post('diagnostics/reports',data,foreign)).statusCode).toBe(403)
    expect((await get('administration/diagnostics/reports/'+id+'/codex',foreign)).statusCode).toBe(404)
    const packet = (await get('administration/diagnostics/reports/'+id+'/codex?group=yes',admin)).json()
    expect(packet.reports).toHaveLength(1)
    expect(packet.reports[0]).not.toHaveProperty('description')
    expect(packet.reports[0]).not.toHaveProperty('clientId')
    expect((await post('diagnostics/reports',{ ...data,id: uuidv7(),screenshot: 'iVBORw==' },owner)).statusCode).toBe(400)
    expect((await post('diagnostics/reports',{ ...data,id: uuidv7() },owner)).statusCode).toBe(200)
    expect((await pool.query('SELECT count(*)::int AS count FROM diagnostic_images WHERE organization_id=$1',[org])).rows[0].count).toBe(1)
    const edit = { expectedRevision: 1,state: 'reviewing',fixCommit: null,fixVersion: null }
    expect((await post('administration/diagnostics/reports/'+id,edit,admin)).statusCode).toBe(204)
    expect((await post('administration/diagnostics/reports/'+id,edit,admin)).statusCode).toBe(409)
  } finally {
    await app.close()
    await pool.end()
  }
},60000)
