import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { startCaseFileServer } from '../src/case-file-server.js'
import type { AgentConfig } from '../src/config.js'
import { browseValueLossArchive, isStableArchivePath } from '../src/value-loss-archive.js'

it('lists root documents and nested irregular paths without crossing a junction', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'hb-value-loss-test-'))
  const root = join(temporary, 'archive')
  const other = join(temporary, 'other')
  const nested = ['Ay 2', 'Düzensiz (örnek)']
  const signal = new AbortController().signal
  try {
    await mkdir(join(root, ...nested), { recursive: true })
    await mkdir(other)
    await writeFile(join(root, 'Kök.pdf'), 'fixture')
    await writeFile(join(root, ...nested, 'Belge.pdf'), 'fixture')
    await writeFile(join(other, 'Private.pdf'), 'fixture')
    await symlink(other, join(root, 'Geçiş'), process.platform === 'win32' ? 'junction' : 'dir')
    expect(await browseValueLossArchive(root, [], signal)).toEqual({
      path: [],
      omitted: 1,
      entries: expect.arrayContaining([
        expect.objectContaining({ name: 'Kök.pdf', kind: 'document', size: 7 }),
        expect.objectContaining({ name: 'Ay 2', kind: 'folder', size: null }),
      ]),
    })
    expect((await browseValueLossArchive(root, nested, signal)).entries).toEqual([
      expect.objectContaining({ name: 'Belge.pdf', kind: 'document' }),
    ])
    await expect(browseValueLossArchive(root, ['Geçiş'], signal)).rejects.toThrow('entry_not_found')
    await expect(browseValueLossArchive(root, ['..', 'other'], signal)).rejects.toThrow()
    await expect(browseValueLossArchive(join(root, 'Geçiş'), [], signal)).rejects.toThrow('storage_unavailable')
    await expect(browseValueLossArchive(join(root, 'Eksik'), [], signal)).rejects.toThrow('storage_unavailable')
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
})

it.runIf(process.platform === 'win32')('requires the configured archive to name a volume or server share', () => {
  expect(isStableArchivePath('P:\\Arşiv')).toBe(false)
  expect(isStableArchivePath('\\\\?\\Volume{12345678-1234-abcd-1234-123456789abc}\\Arşiv')).toBe(true)
  expect(isStableArchivePath('\\\\office-server\\records\\Arşiv')).toBe(true)
})

it('File Agent provisions only within the authorized fresh provider destination and checks application ownership', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hb-value-loss-output-'))
  const physicalRoot = join(root, 'output')
  const databasePath = join(root, 'pcloud.sqlite')
  await mkdir(physicalRoot)
  const database = new DatabaseSync(databasePath)
  database.exec('CREATE TABLE setting(id TEXT, value TEXT); INSERT INTO setting VALUES (\'userid\', \'123\');'
    + 'CREATE TABLE folder(id INTEGER, parentfolderid INTEGER, name TEXT);'
    + 'INSERT INTO folder VALUES (100, 0, \'Office\'), (200, 100, \'Pilot\');'
    + 'CREATE TABLE file(id INTEGER, parentfolderid INTEGER, name TEXT, hash TEXT, size INTEGER);'
    + 'CREATE TABLE task(id INTEGER, itemid INTEGER, localitemid INTEGER, newitemid INTEGER);'
    + 'CREATE TABLE fstask(id INTEGER, fileid INTEGER);'
    + 'CREATE TABLE syncfolder(folderid INTEGER, localpath TEXT, synctype INTEGER);')
  database.prepare('INSERT INTO syncfolder VALUES (200, ?, 3)').run(physicalRoot)
  const socket = createServer()
  await new Promise<void>(done => socket.listen(0, '127.0.0.1', done))
  const { port } = socket.address() as { port: number }
  await new Promise<void>(done => socket.close(() => done()))
  const connection = { organizationId: randomUUID(), port, secret: randomUUID().repeat(2) }
  const config: AgentConfig = {
    apiBaseUrl: 'http://127.0.0.1', agentId: randomUUID(), agentSecret: 'fixture', roots: {},
    leaseSeconds: 120, pollIntervalMs: 5000, freshnessGate: {
      toolPath: fileURLToPath(new URL('../../../deploy/windows-service/pcloud-session0-freshness-gate.mjs', import.meta.url)),
      pcloudLocalDatabasePath: databasePath, attestationStoreDirectory: root, topLevelFolderName: 'legacy',
    },
    valueLossOutputBinding: { physicalRoot, providerTopLevel: 'Office', providerPath: 'Pilot', providerAccountId: '123', providerFolderId: '200' },
  }
  const agent = await startCaseFileServer(config, connection)
  const applicationId = randomUUID()
  const workspaceId = randomUUID()
  const place = (workspace = workspaceId, organization = connection.organizationId) => fetch(
    'http://127.0.0.1:' + port + '/value-loss-output', { method: 'POST',
      headers: { authorization: 'Bearer ' + connection.secret, 'x-hb-office': organization, 'content-type': 'application/json' },
      body: JSON.stringify({ applicationId, workspaceId: workspace }),
    },
  )
  try {
    expect((await place(workspaceId, randomUUID())).status).toBe(403)
    database.exec('UPDATE folder SET id=201 WHERE id=200')
    expect((await place()).status).toBe(503)
    database.exec('UPDATE folder SET id=200 WHERE id=201; INSERT INTO task VALUES (1, 200, 0, 0)')
    expect((await place()).status).toBe(503)
    expect((await browseValueLossArchive(physicalRoot, [], AbortSignal.timeout(5000))).entries).toEqual([])
    database.exec('DELETE FROM task')
    expect((await place()).status).toBe(200)
    expect((await place()).status).toBe(200)
    const folder = 'application-' + applicationId
    database.prepare('INSERT INTO folder VALUES (300, 200, ?)').run(folder)
    const research = () => fetch('http://127.0.0.1:' + port + '/value-loss-output/research', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + connection.secret, 'x-hb-office': connection.organizationId, 'content-type': 'application/json' },
      body: JSON.stringify({
        applicationId, workspaceId, owner: randomUUID(),
        source: { root: 'unbound', path: ['Report.pdf'], modifiedAt: new Date().toISOString(), size: 10 },
        binding: { entryId: randomUUID(), reportSha256: 'a'.repeat(64), vehicleIndex: 0 },
        operation: { action: 'market-candidates' },
      }),
    })
    // An empty, verified workspace proceeds to the source check.
    expect((await research()).status).toBe(404)
    await writeFile(join(physicalRoot, folder, 'unverified.json'), '{}')
    expect((await research()).status).toBe(503)
    const other = await place(randomUUID())
    expect(other.status).toBe(503)
    const output = await browseValueLossArchive(physicalRoot, [], AbortSignal.timeout(5000))
    expect(output.entries.map(item => item.name)).toEqual(['application-' + applicationId])
  } finally {
    await agent()
    database.close()
    await rm(root, { recursive: true, force: true })
  }
}, 30_000)
