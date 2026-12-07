import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { caseResearchTsbCapture, caseResearchTsbQuery } from '@hasarbotu/contracts'
import type { DesktopShell } from './shell.js'

import { readTsbPage } from './tsb-page.js'

const origin = 'https://www.tsb.org.tr'

export function startTsbResearch(shell: DesktopShell) {
  let active: { id: string; window: BrowserWindow; cancelled: boolean } | undefined
  const trusted = (event: IpcMainInvokeEvent) => event.sender === shell.window.webContents
    && event.senderFrame === event.sender.mainFrame && event.senderFrame?.url.startsWith(shell.origin + '/')
  ipcMain.handle('hasarbotu:research-tsb-cancel', (event, id: unknown) => {
    if (!trusted(event) || !active || active.id !== id) return
    active.cancelled = true
    if (!active.window.isDestroyed()) active.window.destroy()
  })
  ipcMain.handle('hasarbotu:research-tsb', async (event, id: unknown, raw: unknown) => {
    if (!trusted(event)) throw new Error('research_untrusted')
    if (active || typeof id !== 'string' || !/^[a-f0-9-]{36}$/u.test(id)) throw new Error('research_busy')
    const query = caseResearchTsbQuery.parse(raw)
    const window = new BrowserWindow({ width: 1440, height: 1100, show: false, useContentSize: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false,
        partition: 'tsb-research-' + randomUUID() },
    })
    const job = { id, window, cancelled: false }
    active = job
    const session = window.webContents.session
    let restriction: { httpStatus: number; resource: 'page' | 'query' } | undefined
    let expired = false
    let archiveDay: string | undefined
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    session.setPermissionCheckHandler(() => false)
    session.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: new URL(details.url).origin !== origin })
    })
    session.webRequest.onCompleted({ urls: [origin + '/*'] }, details => {
      if (['mainFrame', 'xhr'].includes(details.resourceType) && [401, 403, 429].includes(details.statusCode)) {
        restriction = { httpStatus: details.statusCode, resource: details.resourceType === 'mainFrame' ? 'page' : 'query' }
        if (!window.isDestroyed()) window.destroy()
        return
      }
      const url = new URL(details.url)
      if (details.statusCode === 200 && url.pathname === '/InsuranceArchive/GetUploadFile') {
        archiveDay = url.searchParams.get('Date') ?? undefined
      }
    })
    session.on('will-download', event => event.preventDefault())
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    const timer = setTimeout(() => {
      expired = true
      if (!window.isDestroyed()) window.destroy()
    }, 40_000)
    try {
      await window.loadURL(origin + (query.period.kind === 'current' ? '/tr/kasko-deger-listesi' : '/tr/kasko-arsiv-listesi'))
      const observation = await window.webContents.executeJavaScriptInIsolatedWorld(1004, [
        { code: `(${readTsbPage.toString()})(${JSON.stringify(query)})` },
      ]) as Awaited<ReturnType<typeof readTsbPage>>
      if (query.period.kind === 'historical' && archiveDay !== query.period.day) throw new Error('tsb_date_unverified')
      if (observation.candidates) return { status: 'candidates' as const, candidates: observation.candidates }
      if (observation.unavailable) return { status: 'unavailable' as const, field: observation.unavailable }
      const { code, type, amountKurus, url, publishedOn } = observation
      const screenshot = (await window.webContents.capturePage()).toPNG().toString('base64')
      return { status: 'captured' as const, capture: caseResearchTsbCapture.parse({
        period: query.period, amountKurus, url, publishedOn,
        vehicle: { ...query.vehicle, type: type ?? query.vehicle.type, code: query.vehicle.code ?? code }, observedAt: new Date().toISOString(), screenshot,
      }) }
    } catch {
      if (job.cancelled) return { status: 'cancelled' as const }
      if (expired) return { status: 'timeout' as const }
      if (restriction) return { status: 'restricted' as const, ...restriction }
      throw new Error('tsb_capture_failed')
    } finally {
      clearTimeout(timer)
      if (!window.isDestroyed()) window.destroy()
      active = undefined
    }
  })
  shell.window.once('closed', () => {
    if (active && !active.window.isDestroyed()) active.window.destroy()
    ipcMain.removeHandler('hasarbotu:research-tsb')
    ipcMain.removeHandler('hasarbotu:research-tsb-cancel')
  })
}
