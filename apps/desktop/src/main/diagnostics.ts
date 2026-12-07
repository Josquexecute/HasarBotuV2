import { app, ipcMain } from 'electron'
import { randomBytes, randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'

type TechnicalEvent = { source: 'api' | 'ipc'; code: string; httpStatus?: number; requestId?: string }
export function startDesktopDiagnostics(window: Electron.BrowserWindow, origin: string) {
  const contents = window.webContents
  const identityPath = join(app.getPath('userData'), 'diagnostic-client-id')
  const proofPath = join(app.getPath('userData'), 'diagnostic-client-proof')
  let proof: Promise<string> | undefined
  const commit = app.isPackaged
    ? readFile(join(process.resourcesPath,'build-commit.txt'),'utf8').then(value => /^[a-f0-9]{40}$/u.test(value.trim()) ? value.trim() : null).catch(() => null)
    : Promise.resolve(null)
  let identity: Promise<string> | undefined
  const loadIdentity = () => identity ??= (async () => {
    try {
      const saved = (await readFile(identityPath,'utf8')).trim()
      if (/^[a-f0-9-]{36}$/u.test(saved)) return saved
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const id = randomUUID()
    await writeFile(identityPath,id,{ mode: 0o600 })
    return id
  })().catch(error => { identity = undefined; throw error })

  const loadProof = () => proof ??= (async () => {
    try {
      const existing = (await readFile(proofPath,'utf8')).trim()
      if (/^[a-f0-9]{64}$/u.test(existing)) return existing
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const generated = randomBytes(32).toString('hex')
    await writeFile(proofPath,generated,{ mode: 0o600 })
    return generated
  })().catch(error => { proof = undefined; throw error })
  const priorUpdate = (async () => {
    try {
      const base = app.getPath('userData')
      const status = JSON.parse((await readFile(join(base,'update-status.json'),'utf8')).replace(/^\uFEFF/u,''))
      if (status.phase === 'error') return 'error'
      if (status.phase !== 'installing' || !/^[a-f0-9]{64}$/u.test(status.sha256)) return null
      if (status.version === app.getVersion()) return 'installed'
      const completion = JSON.parse((await readFile(join(base,'updates',status.sha256,'install-result.json'),'utf8')).replace(/^\uFEFF/u,''))
      if (Date.parse(completion.finishedAt) < Date.parse(status.checkedAt)) return null
      return completion.installerExitCode !== 0 || completion.error ? 'install-failed' : null
    } catch { return null }
  })()
  const crashPath = join(app.getPath('userData'),'diagnostic-crash.json')
  const bootId = randomUUID()
  let owner: string | undefined
  let events: TechnicalEvent[] = []
  const record = (event: TechnicalEvent) => {
    if (!owner) return
    events.push(event)
    if (events.length > 16) events.shift()
  }
  const requests = contents.session.webRequest
  const apiFilter = { urls: [origin + '/api/*'] }
  requests.onCompleted(apiFilter,details => {
    if (details.webContentsId !== contents.id || details.statusCode < 400 || details.url.startsWith(origin+'/api/v1/diagnostics/')) return
    const header = Object.entries(details.responseHeaders ?? {}).find(([key]) => key.toLowerCase() === 'x-request-id')?.[1]?.[0]
    record({ source: 'api',code: 'http-error',httpStatus: details.statusCode,
      ...(header && /^req-[a-z0-9]{1,24}$/u.test(header) ? { requestId: header } : {}) })
  })
  requests.onErrorOccurred(apiFilter,details => {
    if (details.webContentsId === contents.id && !details.url.startsWith(origin+'/api/v1/diagnostics/')) {
      record({ source: 'api',code: 'transport-error' })
    }
  })
  let crash: Promise<{ id: string; owner: string; occurredAt: string; source: 'renderer' | 'main'; code: string; frames: string[]; version: string; commit: string | null } | null> | undefined

  function trusted(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) {
    if (event.sender !== contents || event.senderFrame !== contents.mainFrame
      || !event.senderFrame?.url.startsWith(origin + '/')) throw new Error('Untrusted diagnostics caller')
  }
  const handle = async (event: Electron.IpcMainInvokeEvent) => {
    trusted(event)
    return {
      id: await loadIdentity(),
      proof: await loadProof(),
      priorUpdate: await priorUpdate,
      computer: hostname().replace(/[^\p{L}\p{N}_.-]/gu,'_').slice(0,63) || 'unknown',
      os: process.platform,
      runningVersion: app.getVersion(),
      installedVersion: app.isPackaged ? app.getVersion() : null,
      commit: await commit,
      uptimeSeconds: Math.trunc(process.uptime()),
      memoryBytes: process.memoryUsage.rss(),
      events,
    }
  }
  function ipcFailure(event: Electron.IpcMainEvent,channel: unknown) {
    try { trusted(event) } catch { return }
    if (typeof channel !== 'string' || !['hasarbotu:oauth-focus','hasarbotu:update-check','hasarbotu:update-install','hasarbotu:open-case-folder','hasarbotu:research-tsb'].includes(channel)) return
    record({ source: 'ipc',code: channel.slice('hasarbotu:'.length) })
  }
  ipcMain.on('hasarbotu:diagnostic-ipc-failure',ipcFailure)
  ipcMain.handle('hasarbotu:diagnostic-snapshot',handle)
  ipcMain.handle('hasarbotu:diagnostic-capture',async event => {
    trusted(event)
    if (!owner || !window.isVisible() || window.isMinimized()) return null
    const image = await contents.capturePage()
    const { width,height } = image.getSize()
    if (!width || !height) return null
    for (const bound of [640,480,320]) {
      const ratio = Math.min(1,bound/width,480/height)
      const png = image.resize({ width: Math.max(1,Math.floor(width*ratio)),height: Math.max(1,Math.floor(height*ratio)) }).toPNG()
      if (png.length <= 160000) return png.toString('base64')
    }
    return null
  })
  ipcMain.handle('hasarbotu:diagnostic-login', async (event,input: unknown) => {
    trusted(event)
    if (input !== null && (typeof input !== 'string' || !/^[a-f0-9-]{36}:[a-f0-9-]{36}$/u.test(input))) return null
    if (owner !== input) events = []
    owner = input ?? undefined
    if (!owner) return null
    crash ??= readFile(crashPath,'utf8').then(value => JSON.parse(value)).catch(() => null)
    const pending = await crash
    return pending?.owner === owner && pending.id !== bootId ? pending : null
  })
  let buildCommit: string | null = null
  void commit.then(value => { buildCommit = value })
  function persist(source: 'renderer' | 'main',code: string,frames: string[] = []) {
    if (!owner) return
    try {
      writeFileSync(crashPath,JSON.stringify({
        id: bootId,owner,occurredAt: new Date().toISOString(),source,code,frames,version: app.getVersion(),commit: buildCommit,
      }),{ mode: 0o600 })
    } catch { /* A diagnostic write must never interfere with crash handling. */ }
  }
  const mainFailure = (error: Error) => {
    const frames = [...(error.stack ?? '').matchAll(/[/\\]dist[/\\]main[/\\]([a-zA-Z][a-zA-Z0-9_-]{0,79}\.js:\d{1,8}:\d{1,8})/gu)]
      .slice(0,8).map(match => match[1]!)
    persist('main','uncaught-exception',frames)
  }
  process.on('uncaughtExceptionMonitor',mainFailure)
  contents.on('render-process-gone',(_event,details) => {
    if (['crashed','oom','abnormal-exit'].includes(details.reason)) persist('renderer',details.reason)
  })
  window.once('closed',() => {
    ipcMain.removeListener('hasarbotu:diagnostic-ipc-failure',ipcFailure)
    ipcMain.removeHandler('hasarbotu:diagnostic-snapshot')
    ipcMain.removeHandler('hasarbotu:diagnostic-login')
    ipcMain.removeHandler('hasarbotu:diagnostic-capture')
    process.off('uncaughtExceptionMonitor',mainFailure)
    requests.onCompleted(null)
    requests.onErrorOccurred(null)
  })
}
