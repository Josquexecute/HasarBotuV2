import { contextBridge, ipcRenderer } from 'electron'

/**
 * Preload allowlist (D2).
 *
 * Desktop information stays data-only. The user's appearance feature adds a
 * separate, cosmetic-only surface; no generic IPC, URL, filesystem or Electron
 * API is exposed. Main validates the sender frame and every appearance field.
 *
 * UI verisi göreli `/api/...` üzerinden gelir. Kullanıcının istediği renk
 * ve güncelleme komutları ayrı, dar yüzeylerde main-frame doğrulamasıyla
 * uygulanır; renderer kurulum yolu veya indirme adresi belirleyemez.
 *
 * `sandbox: true` olduğu için bu dosya CommonJS olmalıdır; kaynak `.cts`
 * yazılır ve `.cjs` olarak derlenir.
 */

function invokeWithDiagnostics(channel: string,...args: unknown[]) {
  return ipcRenderer.invoke(channel,...args).catch((error: unknown) => {
    try { ipcRenderer.send('hasarbotu:diagnostic-ipc-failure',channel) } catch { /* Preserve the caller's original failure. */ }
    throw error
  })
}
const surface = Object.freeze({
  /** UI, masaüstü kabuğunda çalıştığını bu bayrakla ayırt edebilir. */
  isDesktopShell: true,
  /** Yalnız bilgi amaçlı; OS kimliği dışında hiçbir ayrıntı taşımaz. */
  platform: process.platform,
})

contextBridge.exposeInMainWorld('hasarbotuDesktop', surface)
contextBridge.exposeInMainWorld('hasarbotuOAuth', Object.freeze({
  focus: () => invokeWithDiagnostics('hasarbotu:oauth-focus'),
}))
// Only trusted main-frame check/install commands; renderers supply no URLs or paths.
contextBridge.exposeInMainWorld('hasarbotuUpdates', Object.freeze({
  check: () => invokeWithDiagnostics('hasarbotu:update-check'),
  install: () => invokeWithDiagnostics('hasarbotu:update-install'),
  onState: (callback: unknown) => {
    if (typeof callback !== 'function') throw new TypeError('Update callback must be a function')
    const listener = (_event: unknown, value: unknown) => callback(value)
    ipcRenderer.on('hasarbotu:update-state', listener)
    return () => ipcRenderer.removeListener('hasarbotu:update-state', listener)
  },
}))
contextBridge.exposeInMainWorld('hasarbotuCatTyping', Object.freeze({
  get: () => ipcRenderer.invoke('hasarbotu:assistant-typing-get'),
  set: (value: boolean) => typeof value === 'boolean' && ipcRenderer.invoke('hasarbotu:assistant-typing-set', value),
}))
contextBridge.exposeInMainWorld('hasarbotuDesktopCat', Object.freeze({
  get: () => ipcRenderer.invoke('hasarbotu:desktop-cat-get'),
  set: (value: unknown) => ipcRenderer.invoke('hasarbotu:desktop-cat-set', value),
}))

// Only trusted input in this HasarBotu window can display a key label.
function sendCatKey(event: KeyboardEvent) {
  if (!event.isTrusted || event.isComposing) return
  const sensitive = 'input[type="password"], input[autocomplete~="one-time-code"], input[autocomplete~="current-password"], input[autocomplete~="new-password"]'
  if (event.type === 'keydown' && (document.activeElement?.matches(sensitive)
    || event.composedPath().some(target => target instanceof Element && target.matches(sensitive)))) return
  const modifiers = Number(event.shiftKey) | (Number(event.ctrlKey) << 1) | (Number(event.altKey) << 2)
    | (Number(event.metaKey) << 3) | (Number(event.getModifierState('AltGraph')) << 4)
  ipcRenderer.send('hasarbotu:assistant-key', event.type, event.code, event.type === 'keydown' ? event.key : '', modifiers)
}
window.addEventListener('keydown', sendCatKey, true)
window.addEventListener('keyup', sendCatKey, true)
contextBridge.exposeInMainWorld('hasarbotuAppearance', Object.freeze({
  set: (value: unknown) => ipcRenderer.invoke('hasarbotu:assistant-appearance', value),
  onReady: (callback: unknown) => {
    if (typeof callback !== 'function') throw new TypeError('Appearance callback must be a function')
    const listener = () => callback()
    ipcRenderer.on('hasarbotu:appearance-ready', listener)
    return () => ipcRenderer.removeListener('hasarbotu:appearance-ready', listener)
  },
}))
contextBridge.exposeInMainWorld('hasarbotuTouch', Object.freeze({
  control: (value: unknown) => ipcRenderer.invoke('hasarbotu:touch-control', value),
  getState: () => ipcRenderer.invoke('hasarbotu:touch-state'),
  onState: (callback: unknown) => {
    if (typeof callback !== 'function') throw new TypeError('Touch callback must be a function')
    const listener = (_event: unknown, value: unknown) => callback(value)
    ipcRenderer.on('hasarbotu:touch-state', listener)
    return () => ipcRenderer.removeListener('hasarbotu:touch-state', listener)
  },
}))
contextBridge.exposeInMainWorld('hasarbotuAssistantFeedback', Object.freeze({
  noteSaved: () => ipcRenderer.send('hasarbotu:assistant-success'),
  activity: (id: unknown, phase: unknown, message?: unknown) => ipcRenderer.send('hasarbotu:assistant-feedback', { type: 'activity', id, phase, message }),
  taskCompleted: () => ipcRenderer.send('hasarbotu:assistant-feedback', { type: 'completed' }),
  notificationReceived: () => ipcRenderer.send('hasarbotu:assistant-feedback', { type: 'notification' }),
}))

contextBridge.exposeInMainWorld('hasarbotuFolders', Object.freeze({
  open: (key: string, path: string, chooseRoot?: boolean, folderIdentity?: unknown) => invokeWithDiagnostics('hasarbotu:open-case-folder', key, path, chooseRoot, folderIdentity),
}))

contextBridge.exposeInMainWorld('hasarbotuDiagnostics', Object.freeze({
  snapshot: () => ipcRenderer.invoke('hasarbotu:diagnostic-snapshot'),
  capture: () => ipcRenderer.invoke('hasarbotu:diagnostic-capture'),
  login: (owner: string | null) => ipcRenderer.invoke('hasarbotu:diagnostic-login',owner),
}))

contextBridge.exposeInMainWorld('hasarbotuTsbResearch', Object.freeze({
  capture: (id: unknown, query: unknown) => invokeWithDiagnostics('hasarbotu:research-tsb', id, query),
  cancel: (id: unknown) => invokeWithDiagnostics('hasarbotu:research-tsb-cancel', id),
}))
