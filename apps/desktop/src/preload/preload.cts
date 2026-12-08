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

// Forward one key label from this window. The field's text stays in the field.
const catKeyRows = [
  'Backquote Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace',
  'Tab KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Backslash',
  'CapsLock KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Enter',
  'ShiftLeft IntlBackslash KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight',
].map(row => row.split(' '))
const catKeys = new Map(catKeyRows.flatMap((row, y) => row.map((code, x) => [code, y * 14 + x + 1] as const)))
catKeys.set('Space', 57)
const extraCatKeys = [
  'Escape F1 F2 F3 F4 F5 F6 F7 F8 F9 F10 F11 F12',
  'ControlLeft MetaLeft AltLeft AltRight MetaRight ContextMenu ControlRight',
  'PrintScreen ScrollLock Pause Insert Home PageUp Delete End PageDown ArrowUp ArrowLeft ArrowDown ArrowRight',
  'NumLock NumpadDivide NumpadMultiply NumpadSubtract Numpad7 Numpad8 Numpad9 NumpadAdd Numpad4 Numpad5 Numpad6 Numpad1 Numpad2 Numpad3 NumpadEnter Numpad0 NumpadDecimal NumpadEqual',
  'IntlYen IntlRo NumpadComma F13 F14 F15 F16 F17 F18 F19 F20 F21 F22 F23 F24',
].join(' ').split(' ')
extraCatKeys.forEach((code, index) => catKeys.set(code, 61 + index))
const keyLabels: Readonly<Record<string, string>> = {
  ' ': 'Space', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  Backspace: '⌫', Enter: '↵', Escape: 'Esc', Delete: 'Del', Insert: 'Ins', Tab: 'Tab',
  PageUp: 'PgUp', PageDown: 'PgDn', Home: 'Home', End: 'End', CapsLock: 'Caps', NumLock: 'Num',
  ScrollLock: 'Scroll', Pause: 'Pause', PrintScreen: 'PrtSc', ContextMenu: 'Menu', Shift: 'Shift',
  Control: 'Ctrl', Alt: 'Alt', AltGraph: 'AltGr', Meta: 'Win', Dead: '◌',
  Clear: 'Clear', Select: 'Select', Help: 'Help',
  AudioVolumeDown: 'Ses −', AudioVolumeUp: 'Ses +', AudioVolumeMute: 'Sessiz',
  MediaPlayPause: '⏯', MediaStop: '⏹', MediaTrackNext: '⏭', MediaTrackPrevious: '⏮',
  BrowserBack: 'Tarayıcı ←', BrowserForward: 'Tarayıcı →', BrowserRefresh: 'Yenile',
  BrowserHome: 'Ana Sayfa', BrowserSearch: 'Ara', BrowserStop: 'Durdur', BrowserFavorites: 'Favoriler',
}
const pressedCatKeys = new Set<number>()
let catInputShown = false
function catKeyLabel(event: KeyboardEvent) {
  const key = event.key
  const name = Object.hasOwn(keyLabels, key) ? keyLabels[key]
    : /^F(?:[1-9]|1\d|2[0-4])$/.test(key) ? key
      : /^[\p{L}\p{N}\p{P}\p{S}]$/u.test(key) ? key.toUpperCase() : undefined
  if (!name) return
  const altGraph = event.getModifierState('AltGraph')
  const modifiers = [
    event.metaKey && key !== 'Meta' && 'Win',
    event.ctrlKey && !altGraph && key !== 'Control' && 'Ctrl',
    altGraph && key !== 'AltGraph' && 'AltGr',
    event.altKey && !altGraph && key !== 'Alt' && 'Alt',
    event.shiftKey && key !== 'Shift' && 'Shift',
  ].filter(Boolean)
  return [...modifiers, event.code.startsWith('Numpad') ? 'Num ' + name : name].join('+')
}
function sendCatKey(event: KeyboardEvent) {
  if (!event.isTrusted) return
  const slot = catKeys.get(event.code)
  if (event.type === 'keyup') {
    if (slot !== undefined && pressedCatKeys.delete(slot)) ipcRenderer.send('hasarbotu:assistant-key', -slot)
    return
  }
  if (event.repeat || event.isComposing) return
  const target = event.composedPath()[0]
  if (target instanceof Element && target.closest('input[type="password"], input[autocomplete~="one-time-code"], input[autocomplete~="current-password"], input[autocomplete~="new-password"]')) return
  const label = catKeyLabel(event)
  if (!label) return
  if (slot !== undefined) pressedCatKeys.add(slot)
  catInputShown = true
  ipcRenderer.send('hasarbotu:assistant-key', slot ?? 60, label)
}
window.addEventListener('keydown', sendCatKey, true)
window.addEventListener('keyup', sendCatKey, true)
window.addEventListener('blur', () => {
  if (!catInputShown) return
  catInputShown = false
  pressedCatKeys.clear()
  ipcRenderer.send('hasarbotu:assistant-key', 0)
})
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
