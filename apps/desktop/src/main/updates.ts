import { app, ipcMain } from 'electron'
import { dirname, join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { DESKTOP_RELEASE_API,DESKTOP_RELEASE_REPOSITORY,parseGitHubDesktopRelease } from '@hasarbotu/contracts'
import type { DesktopUpdateState } from '@hasarbotu/contracts'
import type { DesktopShell } from './shell.js'
import { downloadVerifiedInstaller, isNewerVersion, scheduleUpdateHelper, verifyInstallerVersion, writeUpdateHelper } from './updates-core.js'

export function createUpdateController(apiOrigin: string, onState: (state: DesktopUpdateState) => void) {
  const supported = app.isPackaged && process.platform === 'win32' && process.arch === 'x64'
  let state: DesktopUpdateState = { currentVersion: app.getVersion(), supported, phase: supported ? 'idle' : 'disabled', downloadedBytes: 0 }
  let busy = false
  let diagnosticWrite = Promise.resolve(), lastProgressAt = 0
  const diagnostic: { stage: string; bytes: number; httpStatus?: number | undefined; failureStage?: string | undefined } = { stage: 'idle', bytes: 0 }
  const record = (status: Partial<typeof diagnostic>) => {
    Object.assign(diagnostic, status)
    const snapshot = JSON.stringify({ ...diagnostic, currentVersion: state.currentVersion, version: state.release?.version, sha256: state.release?.sha256, phase: state.phase, checkedAt: new Date().toISOString() })
    diagnosticWrite = diagnosticWrite.then(() => writeFile(join(app.getPath('userData'), 'update-status.json'), snapshot)).catch(() => { console.error('desktop update status could not be recorded') })
  }
  const publish = (next: DesktopUpdateState) => {
    const changed = state.phase !== next.phase
    state = next
    if (changed) record({ stage: next.phase, bytes: next.downloadedBytes, failureStage: next.phase === 'error' ? diagnostic.stage : undefined, ...(next.phase === 'checking' ? { httpStatus: undefined } : {}) })
    onState(state)
  }
  const repository = DESKTOP_RELEASE_REPOSITORY
  const latest = async () => {
    const response = await fetch(DESKTOP_RELEASE_API, {
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(30_000), cache: 'no-store',
    })
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`GitHub güncelleme bilgisi alınamadı (HTTP ${response.status}).`)
    try { return parseGitHubDesktopRelease(await response.json()) }
    catch { throw new Error('Uyumlu kararlı sürüm veya kurulum paketi doğrulanamadı.') }
  }
  const check = async () => {
    if (!supported || busy) return state
    busy = true
    publish({ currentVersion: state.currentVersion, supported, phase: 'checking', downloadedBytes: 0 })
    try {
      const release = await latest()
      publish({ ...state, phase: !release ? 'disabled' : isNewerVersion(release.version, state.currentVersion) ? 'available' : 'current', ...(release ? { release } : {}) })
    } catch (error) { publish({ ...state, phase: 'error', message: error instanceof Error ? error.message : 'Güncelleme kontrol edilemedi.' }) }
    finally { await diagnosticWrite; busy = false }
    return state
  }
  const install = async () => {
    if (!supported || busy || state.phase !== 'available' || !state.release) return state
    const selectedRelease = state.release
    busy = true
    publish({ ...state, phase: 'checking', downloadedBytes: 0 })
    try {
      const release = await latest()
      if (!release || release.sha256 !== selectedRelease.sha256 || !isNewerVersion(release.version, state.currentVersion)) throw new Error('Yayımlanan sürüm değişti. Güncellemeleri yeniden kontrol edin.')
      publish({ ...state, phase: 'downloading', downloadedBytes: 0 })
      const directory = join(app.getPath('userData'), 'updates', release.sha256)
      const installer = await downloadVerifiedInstaller({ release, url: `https://github.com/${repository}/releases/download/v${release.version}/HasarBotu-Kurulum.exe`, directory, fetch, diagnostic: record, progress: bytes => {
        const now = Date.now()
        if (bytes !== release.size && now - lastProgressAt < 250) return
        lastProgressAt = now
        publish({ ...state, downloadedBytes: bytes })
        record({ stage: 'downloading', bytes })
      } })
      publish({ ...state, phase: 'verifying' })
      await verifyInstallerVersion(installer, release.version)
      publish({ ...state, phase: 'preparing' })
      const taskName = `HasarBotu-Update-${process.pid}-${release.sha256.slice(0, 12)}`
      const helper = await writeUpdateHelper({ expectedHash: release.sha256, directory, installer, executable: process.execPath, installDirectory: dirname(process.execPath), pid: process.pid, taskName, apiOrigin, userDataPath: app.getPath('userData') })
      await scheduleUpdateHelper(helper, taskName)
      publish({ ...state, phase: 'installing' })
      app.quit()
    } catch (error) { publish({ ...state, phase: 'error', message: error instanceof Error ? error.message : 'Güncelleme kurulamadı.' }) }
    finally { await diagnosticWrite; busy = false }
    return state
  }
  return { check, install }
}

export function startDesktopUpdates(shell: DesktopShell, apiOrigin: string): () => void {
  let disposed = false
  const { check, install } = createUpdateController(apiOrigin, state => {
    if (!disposed && !shell.window.isDestroyed()) shell.window.webContents.send('hasarbotu:update-state', state)
  })
  const trusted = (event: Electron.IpcMainInvokeEvent) => event.sender === shell.window.webContents
    && event.senderFrame === event.sender.mainFrame && new URL(event.senderFrame.url).origin === shell.origin
  ipcMain.handle('hasarbotu:update-check', event => { if (!trusted(event)) throw new Error('Untrusted update caller'); return check() })
  ipcMain.handle('hasarbotu:update-install', event => { if (!trusted(event)) throw new Error('Untrusted update caller'); return install() })
  const dispose = () => { disposed = true; ipcMain.removeHandler('hasarbotu:update-check'); ipcMain.removeHandler('hasarbotu:update-install') }
  shell.window.once('closed', dispose)
  return dispose
}
