import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { openSync, closeSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { stopPostgresRehearsalCluster } from './postgres-rehearsal-cleanup.mjs'
import pg from 'pg'
import { runMigrations } from '@hasarbotu/database'

if (process.platform !== 'win32' || process.argv.length !== 4) {
  throw new Error('Usage: node scripts/test-postgres-upgrade.mjs <PostgreSQL 17.11 bin> <PostgreSQL 19.0 bin> (Windows)')
}
const bins = process.argv.slice(2).map(path => resolve(path))
const base = resolve(process.env.RUNNER_TEMP ?? '.local')
await mkdir(base, { recursive: true })
const root = await mkdtemp(join(base, 'hasarbotu-pg-upgrade-'))
console.log(root)
const clusters = []
const dump = join(root, 'upgrade.dump')
function tool(bin, name, args, env = process.env, expectedStatuses = [0]) {
  const file = openSync(join(root, name + '.log'), 'a')
  try {
    const result = spawnSync(join(bin, name+'.exe'), args, { env, windowsHide:true, timeout:120000, stdio:['ignore',file,file] })
    assert.ifError(result.error)
    assert.ok(expectedStatuses.includes(result.status), name + ' exit status: ' + result.status)
    return result.status
  } finally { closeSync(file) }
}
async function start(bin, major) {
  const data = join(root, 'data-' + major)
  const password = randomBytes(24).toString('hex')
  const pwfile = join(root, 'password-' + major)
  await writeFile(pwfile, password, { flag: 'wx', mode: 0o600 })
  try {
    tool(bin, 'initdb', ['-D', data, '-U', 'hb_test', '--auth=scram-sha-256', '--locale=C', '--encoding=UTF8', '--pwfile=' + pwfile])
  } finally {
    await unlink(pwfile)
  }
  const socket = createServer()
  await new Promise((done, fail) => {
    socket.once('error', fail)
    socket.listen(0, '127.0.0.1', done)
  })
  const { port } = socket.address()
  await new Promise(done => socket.close(done))
  const cluster = { bin, data, started: false }
  clusters.push(cluster)
  tool(bin, 'pg_ctl', ['-D', data, '-l', join(root, 'server-' + major + '.log'), '-o', '-h 127.0.0.1 -p ' + port, '-w', 'start'])
  cluster.started = true
  const url = `postgres://hb_test:${password}@127.0.0.1:${port}/`
  const admin = new pg.Client({ connectionString: url + 'postgres' })
  const databases = major === 19 ? ['upgrade_test', 'identity_test', 'fresh_test'] : ['upgrade_test']
  try {
    await admin.connect()
    for (const db of databases) await admin.query('CREATE DATABASE ' + db + ' TEMPLATE template0')
  } finally {
    await admin.end()
  }
  const env = { ...process.env, PGHOST: '127.0.0.1', PGPORT: String(port), PGUSER: 'hb_test', PGPASSWORD: password, PGDATABASE: 'upgrade_test' }
  delete env.PGSERVICE
  delete env.PGHOSTADDR
  return { url, env }
}
const names=['A','Z','Ç','Ğ','I','İ','Ö','Ş','Ü','ı','ç','ğ','ö','ş','ü']
const byteOrder=[...names].sort((a,b)=>Buffer.compare(Buffer.from(a),Buffer.from(b)))
async function snapshot(pool){
  const tables=(await pool.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows
  const rows={}
  for(const {tablename} of tables){
    assert.match(tablename,/^[a-z0-9_]+$/)
    const { rows: data } = await pool.query(`
      SELECT to_jsonb(t)::text AS row
      FROM public."${tablename}" t
      ORDER BY (to_jsonb(t)::text) COLLATE "C"
    `)
    rows[tablename]=[data.length,createHash('sha256').update(JSON.stringify(data)).digest('hex')]
  }
  return rows
}
async function indexes(pool){
  const { rows } = await pool.query(`
    SELECT i.relname, x.indisvalid, x.indisready, pg_get_indexdef(i.oid) AS definition
    FROM pg_index x
    JOIN pg_class i ON i.oid = x.indexrelid
    JOIN pg_namespace n ON n.oid = i.relnamespace
    WHERE n.nspname = 'public'
    ORDER BY i.relname
  `)
  assert.ok(rows.every(r=>r.indisvalid&&r.indisready))
  return rows
}
function check(args, env){
  const result = spawnSync(process.execPath, args, { env, windowsHide: true, encoding: 'utf8', timeout: 300_000 })
  const password = new URL(env.TEST_DATABASE_URL).password
  for (const output of [result.stdout, result.stderr]) {
    if (output) process.stdout.write(output.replaceAll(password, '[REDACTED]'))
  }
  assert.ifError(result.error)
  assert.equal(result.status, 0, 'test child failed')
}
const pools=[]
let rehearsalFailure
try {
  const from = await start(bins[0], 17)
  const to = await start(bins[1], 19)
  const source = new pg.Pool({ connectionString: from.url + 'upgrade_test' })
  const target = new pg.Pool({ connectionString: to.url + 'upgrade_test' })
  pools.push(source, target)
  for(const [p,num] of [[source,'170011'],[target,'190000']]){
    for(const [key,value] of Object.entries({server_version_num:num,server_encoding:'UTF8',standard_conforming_strings:'on'}))
      assert.equal((await p.query('SHOW '+key)).rows[0][key],value)
    assert.deepEqual((await p.query('SELECT datcollate, datctype FROM pg_database WHERE datname=current_database()')).rows,[{datcollate:'C',datctype:'C'}])
  }
  const migrations=await runMigrations({databaseUrl:from.url+'upgrade_test',quiet:true})
  await source.query('CREATE TABLE upgrade_probe(id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, label text NOT NULL UNIQUE, payload jsonb NOT NULL, raw bytea NOT NULL)')
  for(const name of names) await source.query('INSERT INTO upgrade_probe(label,payload,raw) VALUES($1,$2,$3)',[name,{phrase:'İstanbul, Çığ, Şişli – '+name},Buffer.from([0,255,92])])
  await source.query("INSERT INTO organizations(id,code,name) VALUES('11111111-1111-4111-8111-111111111111','synthetic-upgrade','İstanbul Çığ Şirketi')")
  const before=await snapshot(source), sourceIndexes=await indexes(source)
  tool(bins[1],'pg_dump',['--no-password','--format=custom','--quote-all-identifiers','--no-owner','--no-privileges','--file',dump],from.env)
  const restoreArgs = ['--no-password', '--exit-on-error', '--single-transaction', '--no-owner', '--no-privileges', '--dbname', 'upgrade_test', dump]
  // Force a schema conflict after restore has started, then verify the entire transaction rolled back.
  await target.query('CREATE TABLE upgrade_probe (marker text); INSERT INTO upgrade_probe VALUES (\'restore-conflict\')')
  const beforeFailedRestore = await snapshot(target)
  tool(bins[1], 'pg_restore', restoreArgs, to.env, [1])
  assert.deepEqual(await snapshot(target), beforeFailedRestore)
  await target.query('DROP TABLE upgrade_probe')
  tool(bins[1], 'pg_restore', restoreArgs, to.env)
  assert.deepEqual(await snapshot(target),before)
  assert.deepEqual(await indexes(target),sourceIndexes)
  assert.equal((await runMigrations({databaseUrl:to.url+'upgrade_test',quiet:true})).length,0)
  const fresh=to.url+'fresh_test'
  assert.deepEqual(await runMigrations({databaseUrl:fresh,quiet:true}),migrations)
  assert.equal((await runMigrations({databaseUrl:fresh,direction:'down',quiet:true})).length,1)
  assert.equal((await runMigrations({databaseUrl:fresh,quiet:true})).length,1)
  for(const pool of [source,target]){
    assert.deepEqual((await pool.query('SELECT label FROM upgrade_probe ORDER BY label')).rows.map(r=>r.label),byteOrder)
    const clients=await Promise.all(Array.from({length:8},()=>pool.connect()))
    try{
      const pids=await Promise.all(clients.map(c=>c.query('SELECT pg_backend_pid() AS pid')))
      assert.equal(new Set(pids.map(r=>r.rows[0].pid)).size,8)
      const [writer,reader]=clients
      await writer.query('BEGIN')
      const id=(await writer.query("INSERT INTO upgrade_probe(label,payload,raw) VALUES('commit','{}','') RETURNING id")).rows[0].id
      assert.equal(id,16)
      assert.equal((await reader.query("SELECT id FROM upgrade_probe WHERE label='commit'")).rowCount,0)
      await writer.query('COMMIT')
      assert.equal((await reader.query("SELECT id FROM upgrade_probe WHERE label='commit'")).rowCount,1)
      await writer.query('BEGIN')
      await writer.query("DELETE FROM upgrade_probe WHERE label='commit'")
      await assert.rejects(writer.query("UPDATE upgrade_probe SET label='A' WHERE label='Z'"),{code:'23505'})
      await writer.query('ROLLBACK')
      assert.equal((await reader.query("SELECT id FROM upgrade_probe WHERE label='commit'")).rowCount,1)
    } finally { for(const c of clients)c.release() }
  }
  console.log(JSON.stringify({
    migrations: migrations.length,
    tables: Object.keys(before).length,
    rows: Object.values(before).reduce((sum, [count]) => sum + count, 0),
    indexes: sourceIndexes.length,
    ordered: byteOrder,
    concurrentConnectionsPerVersion: 8,
    failedRestoreRolledBack: true,
    sha256: createHash('sha256').update(JSON.stringify(before)).digest('hex'),
  }))
  const env={...process.env,TEST_DATABASE_URL:to.url+'identity_test',TEST_PG_BIN:bins[1]}
  check(['--test','deploy/windows-service/repair-folder-identity.test.mjs'],env)
  check(['node_modules/vitest/vitest.mjs', 'run', '--root', 'packages/database', '--config', 'vitest.config.ts'], env)
  check(['node_modules/vitest/vitest.mjs', 'run', '--root', 'services/api', '--config', 'vitest.config.ts', 'test/folder-identity-repair.test.ts', 'test/folder-registration.test.ts', 'test/folder-recovery.test.ts'], env)
} catch (error) {
  rehearsalFailure = error
  throw error
} finally {
  const cleanup = await Promise.allSettled(pools.map(pool => pool.end()))
  for (const cluster of clusters.reverse()) {
    try {
      await stopPostgresRehearsalCluster(cluster, (bin, args, statuses) => tool(bin, 'pg_ctl', args, process.env, statuses))
    } catch (reason) {
      cleanup.push({ status: 'rejected', reason })
    }
  }
  const failures = cleanup.filter(result => result.status === 'rejected').map(result => result.reason)
  if (failures.length > 0) {
    if (rehearsalFailure) failures.unshift(rehearsalFailure)
    throw new AggregateError(failures, 'PostgreSQL rehearsal cleanup failed')
  }
}
