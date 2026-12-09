import { app, BrowserWindow, Menu, Tray, dialog, globalShortcut, ipcMain, nativeImage, screen, shell as systemShell, type IpcMainEvent } from 'electron'
import { assistantAppearanceSchema, caseFolderIdentitySchema, DEFAULT_ASSISTANT_APPEARANCE, DEFAULT_DESKTOP_CAT_SETTINGS, desktopCatSettingsSchema, idSchema, pcloudFolderMarkerName, pcloudFolderMarkerSchema, relativePathSchema, storageRootKeySchema, workspaceMarkerName, workspaceMarkerSchema } from '@hasarbotu/contracts'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { lstat, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ASSISTANT_SIZE, assistantEdge, assistantMenuBounds, clampAssistantPosition, isAssistantCommand, isAssistantMenuAction, parseAssistantPosition, type Point } from './assistant-policy.js'
import { createAssistantPositionStore } from './assistant-position.js'
import { createAssistantGazeTracker } from './assistant-gaze.js'
import { AssistantFeedbackState, type AssistantMotionEvent } from './assistant-feedback.js'
import { SECURE_WEB_PREFERENCES } from './security.js'
import { guardAssistantTopmost } from './assistant-topmost.js'
import { listenForCatInput } from './assistant-typing.js'
import { catKeyEvent } from './assistant-keys.js'
import { parseTouchPlayCommand, parseTouchPlayState, type TouchPlayState } from './assistant-play.js'
import { hardenSession, type DesktopShell } from './shell.js'

interface AssistantOptions {
  readonly shell: DesktopShell
  readonly assetRoot: string
  readonly userDataPath: string
  readonly quit: () => void
}

/** Separate UI windows; business operations use the existing authenticated API. */
export async function startDesktopAssistant(options: AssistantOptions) {
  const mainContents = options.shell.window.webContents
  const mainContentsId = mainContents.id
  const statePath = join(options.userDataPath, 'assistant-position.json')
  const url = `${options.shell.origin}/desktop-assistant.html`
  const menuUrl = `${options.shell.origin}/touch-assistant`
  const primary = screen.getPrimaryDisplay().workArea
  let position: Point = { x: primary.x + primary.width - ASSISTANT_SIZE - 16, y: primary.y + Math.round(primary.height / 2) }
  try {
    const saved: unknown = JSON.parse(await readFile(statePath, 'utf8'))
    const parsed = parseAssistantPosition(saved)
    if (parsed) position = parsed
    else console.warn('desktop assistant ignored invalid saved position')
  } catch (error) {
    // A first launch has no preferences; malformed/unreadable preferences are recoverable.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('desktop assistant could not read saved position')
  }
  let windowSize = ASSISTANT_SIZE
  const clamp = (point: Point) => clampAssistantPosition(point, screen.getDisplayNearestPoint(point).workArea, windowSize)
  const edge = () => assistantEdge(position, screen.getDisplayNearestPoint(position).workArea, windowSize)
  position = clamp(position)
  const window = new BrowserWindow({
    ...position, width: ASSISTANT_SIZE, height: ASSISTANT_SIZE,
    title: 'HasarBotu Yardımcı', frame: false, transparent: true, backgroundColor: '#00000000',
    show: false, alwaysOnTop: true, skipTaskbar: true, resizable: false,
    // WS_EX_NOACTIVATE: pointer interaction must not activate the app/taskbar.
    // Keyboard focus is available only through the explicit tray action below.
    focusable: process.platform !== 'win32',
    // Set WS_EX_TOOLWINDOW before the first show, so the passive character is
    // never offered as an Alt+Tab destination. DeleteTab alone only hides its icon.
    ...(process.platform === 'win32' ? { type: 'toolbar' } : {}),
    minimizable: false, maximizable: false, fullscreenable: false, hasShadow: false,
    webPreferences: {
      ...SECURE_WEB_PREFERENCES,
      // Ephemeral partition keeps business cookies and main-window zoom out of the helper.
      partition: 'hasarbotu-assistant',
      preload: fileURLToPath(new URL('../preload/assistant-preload.cjs', import.meta.url)),
    },
  })
  const readyToShow = new Promise<void>((resolve) => window.once('ready-to-show', () => resolve()))
  const stopTopmostGuard = guardAssistantTopmost(window)
  const assistantSession = window.webContents.session
  hardenSession(assistantSession)
  const denyDownload = (event: Electron.Event) => event.preventDefault()
  assistantSession.on('will-download', denyDownload)
  // This renderer may never navigate, spawn windows, or inherit a different document's IPC rights.
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('will-frame-navigate', (event) => event.preventDefault())
  window.webContents.on('will-redirect', (event) => event.preventDefault())
  window.webContents.on('will-attach-webview', (event) => event.preventDefault())
  window.webContents.setZoomFactor(1)
  void window.webContents.setVisualZoomLevelLimits(1, 1)

  const menuWindow = new BrowserWindow({ width: 420,height: 720,title: 'HasarBotu Hızlı İşlemler',show: false,frame: false,
    alwaysOnTop: true,skipTaskbar: true,resizable: false,minimizable: false,maximizable: false,fullscreenable: false,backgroundColor: '#121923',
    // Share HttpOnly authentication with the main app; the character stays isolated.
    webPreferences: { ...SECURE_WEB_PREFERENCES,session: options.shell.window.webContents.session,preload: fileURLToPath(new URL('../preload/assistant-menu-preload.cjs',import.meta.url)) },
  })
  menuWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  menuWindow.webContents.on('will-navigate',(event) => event.preventDefault())
  menuWindow.webContents.on('will-frame-navigate',(event) => event.preventDefault())
  menuWindow.webContents.on('will-redirect',(event) => event.preventDefault())
  menuWindow.webContents.on('will-attach-webview',(event) => event.preventDefault())
  menuWindow.webContents.setZoomFactor(1)
  void menuWindow.webContents.setVisualZoomLevelLimits(1,1)
  const denyMenuDownload = (event: Electron.Event, _item: Electron.DownloadItem, contents: Electron.WebContents) => {
    if (contents === menuWindow.webContents) event.preventDefault()
  }
  menuWindow.webContents.session.on('will-download', denyMenuDownload)

  let tray: Tray | undefined
  let disposed = false
  let cleanup: Promise<void> | undefined
  let quitRequested = false
  let appearance = DEFAULT_ASSISTANT_APPEARANCE
  const catSettingsPath = join(options.userDataPath, 'desktop-cat.json')
  let catSettings = DEFAULT_DESKTOP_CAT_SETTINGS
  try {
    const saved = desktopCatSettingsSchema.safeParse(JSON.parse(await readFile(catSettingsPath, 'utf8')))
    if (saved.success) catSettings = saved.data
    else console.warn('desktop assistant ignored invalid Cat settings')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('desktop assistant could not read Cat settings')
  }
  let playState: (TouchPlayState & { version: number }) | null = null
  let playVersion = 0
  const feedback = new AssistantFeedbackState()
  const sendMotion = (value: AssistantMotionEvent) => {
    if (!disposed && !window.isDestroyed() && window.isVisible() && (!appearance.reduceMotion || value.type === 'working' || value.type === 'error' || appearance.character === 'cat' && value.type === 'notification')) {
      window.webContents.send('hasarbotu:assistant-motion', value)
    }
  }
  const { start: startGaze, stop: stopGaze } = createAssistantGazeTracker({
    enabled: () => !disposed && !window.isDestroyed() && window.isVisible() && !appearance.reduceMotion && !playState?.reducedMotion && (appearance.character === 'cat' || !playState?.paused),
    cursor: () => screen.getCursorScreenPoint(),
    position: () => position,
    size: () => windowSize,
    interactive: () => appearance.character === 'cat',
    send: gaze => window.webContents.send('hasarbotu:assistant-gaze', gaze),
  })
  window.on('show', startGaze)
  window.on('hide', stopGaze)
  let drag: { cursor: Point; origin: Point; moved: boolean; startedAt: number } | undefined
  let menuOpen = false
  const leaveKeyboardMode = () => {
    if (process.platform === 'win32' && !window.isDestroyed() && window.isFocusable()) window.setFocusable(false)
  }
  window.on('blur', leaveKeyboardMode)
  let menuReady: Promise<void> | undefined
  const positionStore = createAssistantPositionStore(statePath, () => console.warn('desktop assistant could not save position'))
  const persist = () => positionStore.save(position)
  const move = (point: Point) => {
    const next = clamp(point)
    if (next.x === position.x && next.y === position.y) return
    position = next
    window.setPosition(position.x, position.y, false)
  }
  const showMain = (route?: string) => {
    const main = options.shell.window
    if (main.isDestroyed()) return
    if (main.isMinimized()) main.restore()
    main.show()
    main.focus()
    // Native actions construct routes; renderers can supply only a validated case identity.
    if (route && main.webContents.getURL() !== `${options.shell.origin}${route}`) {
      void main.loadURL(`${options.shell.origin}${route}`).catch(() => {
        console.error('desktop assistant could not open the requested page')
      })
    }
  }
  const show = () => {
    move(position)
    window.showInactive()
    sendMotion({ type: 'working', active: feedback.working })
    sendMotion({ type: 'error', active: Boolean(feedback.error) })
    sendMotion({ type: 'edge', x: edge() })
  }
  const actions = {
    open: () => showMain(),
    note: () => openMenu(),
    cases: () => openMenu(),notifications: () => showMain('/bildirimler'),settings: () => showMain('/ayarlar'),
    hide: () => { drag = undefined;leaveKeyboardMode();window.hide() },
    reset: () => {
      const area = screen.getPrimaryDisplay().workArea
      move({ x: area.x + area.width - windowSize - 16, y: area.y + Math.round(area.height / 2) })
      persist()
      show()
    },
    quit: options.quit,
  }
  let locked = false
  let shortcutRegistered = false
  const lockShortcut = 'Control+Alt+L'
  const setLock = (value: boolean) => {
    locked = value
    if (locked && drag?.moved) persist()
    drag = undefined
    sendMotion({ type: 'release' })
    leaveKeyboardMode()
    window.setIgnoreMouseEvents(value)
    const item = menu.getMenuItemById('cat-click-through')
    if (item) item.checked = value
  }
  const menu = Menu.buildFromTemplate([
    { label: 'HasarBotu’yu aç',click: actions.open },{ type: 'separator' },
    { label: 'Hızlı not',click: actions.note },{ label: 'Dosyalar',click: actions.cases },
    { label: 'Bildirimler',click: actions.notifications },{ label: 'Ayarlar',click: actions.settings },
    { type: 'separator' },{ label: 'Yardımcıyı göster',click: show },
    { id: 'cat-click-through', label: 'Kedi tıklamalarını arkaya geçir (Ctrl+Alt+L)', type: 'checkbox', enabled: false,
      click: item => setLock(item.checked) },
    { label: 'Yardımcıyı klavyeyle taşı',click: () => { if (locked) setLock(false);show();window.setFocusable(true);window.setSkipTaskbar(true);window.focus() } },
    { label: 'Yardımcıyı gizle',click: actions.hide },{ label: 'Konumu sıfırla',click: actions.reset },
    { type: 'separator' },
    { label: 'HasarBotu’dan çık', click: actions.quit },
  ])
  const applyCatSettings = () => {
    const cat = appearance.character === 'cat'
    const nextSize = cat && catSettings.mini ? 90 : ASSISTANT_SIZE
    if (windowSize !== nextSize) {
      windowSize = nextSize
      position = clamp(position)
      window.setBounds({ ...position, width: windowSize, height: windowSize })
      persist()
    }
    window.setOpacity(cat && !catSettings.greenScreen ? catSettings.opacity / 100 : 1)
    if (process.platform === 'win32') window.setContentProtection(cat && catSettings.hideFromCapture)
    const lockItem = menu.getMenuItemById('cat-click-through')
    if (lockItem) lockItem.enabled = cat
    if (cat && !shortcutRegistered) {
      shortcutRegistered = globalShortcut.register(lockShortcut, () => setLock(!locked))
    } else if (!cat) {
      if (locked) setLock(false)
      if (shortcutRegistered) globalShortcut.unregister(lockShortcut)
      shortcutRegistered = false
    }
    if (lockItem) lockItem.label = shortcutRegistered ? 'Kedi tıklamalarını arkaya geçir (Ctrl+Alt+L)' : 'Kedi tıklamalarını arkaya geçir'
    window.webContents.send('hasarbotu:desktop-cat-style', cat ? {
      coat: catSettings.coat,
      colors: catSettings.palettes.find(item => item.name === catSettings.palette)?.colors ?? null,
      greenScreen: catSettings.greenScreen,
      mini: catSettings.mini,
      opacity: catSettings.greenScreen ? catSettings.opacity / 100 : 1,
    } : null)
  }
  const openMenu = () => {
    drag = undefined
    sendMotion({ type: 'release' })
    if (menuOpen) return
    menuOpen = true
    menuWindow.setBounds(assistantMenuBounds(position,screen.getDisplayNearestPoint(position).workArea))
    // Keep the React workspace out of memory until the first actual menu request.
    menuReady ??= menuWindow.loadURL(menuUrl).then(() => {
    }).catch(error => { menuReady = undefined; throw error })
    void menuReady.then(() => {
      if (disposed || !menuOpen) return
      menuWindow.show()
      menuWindow.setAlwaysOnTop(true,'pop-up-menu')
      menuWindow.focus()
    }).catch(() => {
      if (disposed) return
      menuOpen = false
      console.error('desktop assistant could not load the shortcut panel')
      dialog.showErrorBox('HasarBotu Hızlı İşlemler', 'Panel açılamadı. Yardımcıya tekrar tıklayarak yeniden deneyin.')
    })
  }
  const hideMenu = () => { menuOpen = false;if (!menuWindow.isDestroyed()) menuWindow.hide() }
  const handleMenuAction = (event: IpcMainEvent,action: unknown,caseId?: unknown) => {
    if (disposed || event.sender !== menuWindow.webContents || event.senderFrame !== menuWindow.webContents.mainFrame
      || event.senderFrame?.url !== menuUrl || !isAssistantMenuAction(action)) return
    if (action === 'documents' || (action === 'open' || action === 'notifications') && caseId !== undefined) {
      const parsed = idSchema.safeParse(caseId)
      if (!parsed.success) return
      hideMenu()
      const caseKey = encodeURIComponent(parsed.data)
      showMain(action === 'notifications' ? `/bildirimler?caseId=${caseKey}`
        : `/dosyalar/${caseKey}${action === 'documents' ? '?tab=documents' : ''}`)
      return
    }
    hideMenu()
    if (action === 'close') return
    actions[action]()
  }
  menuWindow.on('blur',hideMenu)
  const trustedPlayUi = (event: Electron.IpcMainInvokeEvent) => {
    const main = options.shell.window.webContents
    return !disposed && (event.sender === main && event.senderFrame === main.mainFrame && event.senderFrame?.url.startsWith(options.shell.origin + '/')
      || event.sender === menuWindow.webContents && event.senderFrame === menuWindow.webContents.mainFrame && event.senderFrame?.url === menuUrl)
  }
  const handlePlayControl = (event: Electron.IpcMainInvokeEvent, value: unknown) => {
    const command = parseTouchPlayCommand(value)
    if (!trustedPlayUi(event) || !command || window.isDestroyed() || appearance.character === 'cat' || command.type === 'play' && (appearance.reduceMotion || playState?.reducedMotion)) return false
    if ((command.type === 'play' || command.type === 'wake') && !window.isVisible()) show()
    window.webContents.send('hasarbotu:touch-control', command)
    return true
  }
  const handlePlayState = (event: IpcMainEvent, value: unknown) => {
    if (disposed || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame?.url !== url) return
    const parsed = parseTouchPlayState(value)
    if (!parsed) return
    if (playState && Object.entries(parsed).every(([key, entry]) => playState?.[key as keyof TouchPlayState] === entry)) return
    playState = { ...parsed, version: ++playVersion }
    syncTyping()
    if (parsed.reducedMotion || parsed.paused && appearance.character !== 'cat') stopGaze()
    else if (window.isVisible()) startGaze()
    for (const contents of [mainContents, menuWindow.webContents]) {
      if (!contents.isDestroyed() && contents.getURL()) contents.send('hasarbotu:touch-state', playState)
    }
  }
  const typingPath = join(options.userDataPath, 'assistant-typing.json')
  let typingEnabled = false
  try { typingEnabled = readFileSync(typingPath, 'utf8') === 'true' } catch { /* Missing preference defaults to off. */ }
  let stopInput: (() => void) | undefined
  let observedExternalTyping = false
  const pressedKeys = new Set<number>()
  const catInputActive = () => !disposed
    && !window.isDestroyed() && window.isVisible() && appearance.character === 'cat'
  const catMotionActive = () => catInputActive()
    && !appearance.reduceMotion && playState?.reducedMotion !== true
  const cancelPaw = () => {
    pressedKeys.clear()
    if (!window.isDestroyed()) window.webContents.send('hasarbotu:assistant-paw-cancel')
  }
  const syncTyping = () => {
    const watch = process.platform === 'win32' && catMotionActive()
    if (stopInput && (!watch || observedExternalTyping !== typingEnabled)) {
      stopInput()
      stopInput = undefined
      cancelPaw()
    }
    if (watch && !stopInput) {
      observedExternalTyping = typingEnabled
      stopInput = listenForCatInput(typingEnabled, paw => {
        if (typingEnabled && catMotionActive() && !mainContents.isFocused() && !menuWindow.isFocused()) {
          window.webContents.send('hasarbotu:assistant-paw', paw)
        }
      }, buttons => {
        if (catMotionActive()) window.webContents.send('hasarbotu:assistant-mouse', buttons)
      }, direction => {
        if (catMotionActive()) window.webContents.send('hasarbotu:assistant-wheel', direction)
      })
    }
  }
  window.on('show', syncTyping)
  window.on('hide', syncTyping)
  const trustedTypingUi = (event: Electron.IpcMainInvokeEvent) => trustedPlayUi(event) && event.sender === mainContents
  ipcMain.handle('hasarbotu:desktop-cat-get', event => trustedTypingUi(event) ? catSettings : null)
  ipcMain.handle('hasarbotu:desktop-cat-set', (event, value: unknown) => {
    if (!trustedTypingUi(event)) return false
    const next = desktopCatSettingsSchema.safeParse(value)
    if (!next.success) return false
    const temporary = catSettingsPath + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(temporary, JSON.stringify(next.data), { flag: 'wx', mode: 0o600 })
      renameSync(temporary, catSettingsPath)
    } catch {
      return false
    } finally {
      try { rmSync(temporary, { force: true }) } catch { /* Best effort cleanup. */ }
    }
    catSettings = next.data
    applyCatSettings()
    if (window.isVisible() && !appearance.reduceMotion) startGaze()
    return true
  })
  const clearCatKeys = () => {
    if (!pressedKeys.size) return
    pressedKeys.clear()
    if (catInputActive()) window.webContents.send('hasarbotu:assistant-key', 0)
  }
  const forwardCatKey = (down: boolean, code: string, key: string, modifiers: number) => {
    if (!catInputActive()) return
    const input = catKeyEvent(code, key, modifiers, down)
    if (!input) return
    if (input.slot < 0 && !pressedKeys.delete(-input.slot)) return
    if (input.slot > 0 && input.slot !== 60) pressedKeys.add(input.slot)
    window.webContents.send('hasarbotu:assistant-key', input.slot, input.label)
  }
  const handleCatKey = (event: IpcMainEvent, kind: unknown, code: unknown, key: unknown, modifiers: unknown) => {
    if (event.sender !== mainContents || event.senderFrame !== mainContents.mainFrame
        || !event.senderFrame?.url.startsWith(options.shell.origin + '/')) return
    if ((kind !== 'keydown' && kind !== 'keyup') || typeof code !== 'string' || code.length > 32 ||
      typeof key !== 'string' || key.length > 32 || typeof modifiers !== 'number' || !Number.isInteger(modifiers) ||
      modifiers < 0 || modifiers > 31 || kind === 'keydown' && !mainContents.isFocused()) return
    forwardCatKey(kind === 'keydown', code, key, modifiers)
  }
  options.shell.window.on('blur', clearCatKeys)
  menuWindow.on('blur', clearCatKeys)
  menuWindow.webContents.on('before-input-event', (_event, input) => {
    if (menuWindow.webContents.getURL() !== menuUrl || !menuWindow.isFocused() ||
      (input.type !== 'keyDown' && input.type !== 'keyUp') || input.isComposing) return
    const modifiers = Number(input.shift) | (Number(input.control) << 1) | (Number(input.alt) << 2) | (Number(input.meta) << 3)
    forwardCatKey(input.type === 'keyDown', input.code, input.key, modifiers)
  })
  ipcMain.on('hasarbotu:assistant-key', handleCatKey)
  ipcMain.handle('hasarbotu:assistant-typing-get', event => trustedTypingUi(event) && process.platform === 'win32' ? typingEnabled : null)
  ipcMain.handle('hasarbotu:assistant-typing-set', (event, value: unknown) => {
    if (!trustedTypingUi(event) || process.platform !== 'win32' || typeof value !== 'boolean') return false
    const temporary = typingPath + '.' + randomUUID()
    try {
      writeFileSync(temporary, String(value), { flag: 'wx' })
      renameSync(temporary, typingPath)
    } catch {
      try { rmSync(temporary, { force: true }) } catch { /* Best effort cleanup. */ }
      return false
    }
    typingEnabled = value
    syncTyping()
    return true
  })
  const handleAppearance = (event: Electron.IpcMainInvokeEvent, value: unknown) => {
    const main = options.shell.window.webContents
    const trustedMain = event.sender === main && event.senderFrame === main.mainFrame && event.senderFrame?.url.startsWith(options.shell.origin + '/')
    const parsed = assistantAppearanceSchema.safeParse(value)
    // The main settings model owns live previews; a stale menu refresh must not
    // republish saved preferences over an unsaved palette selection.
    if (disposed || !trustedMain || !parsed.success) return false
    appearance = parsed.data
    applyCatSettings()
    syncTyping()
    window.webContents.send('hasarbotu:assistant-appearance', appearance)
    if (appearance.reduceMotion) stopGaze()
    else if (window.isVisible()) startGaze()
    sendMotion({ type: 'working', active: feedback.working })
    sendMotion({ type: 'error', active: Boolean(feedback.error) })
    return true
  }
  const handleSuccess = (event: IpcMainEvent) => {
    if (disposed) return
    const main = options.shell.window.webContents
    const trustedMain = event.sender === main && event.senderFrame === main.mainFrame && event.senderFrame?.url.startsWith(options.shell.origin + '/')
    const trustedMenu = event.sender === menuWindow.webContents && event.senderFrame === menuWindow.webContents.mainFrame && event.senderFrame?.url === menuUrl
    if (trustedMain || trustedMenu) sendMotion({ type: 'success' })
  }
  const handleFeedback = (event: IpcMainEvent, value: unknown) => {
    if (disposed) return
    const main = options.shell.window.webContents
    const trustedMain = event.sender === main && event.senderFrame === main.mainFrame && event.senderFrame?.url.startsWith(options.shell.origin + '/')
    const trustedMenu = event.sender === menuWindow.webContents && event.senderFrame === menuWindow.webContents.mainFrame && event.senderFrame?.url === menuUrl
    if (trustedMain || trustedMenu) for (const motion of feedback.accept(event.sender.id, value)) sendMotion(motion)
  }
  const clearMainFeedback = () => { for (const motion of feedback.clear(mainContentsId)) sendMotion(motion) }
  const clearMenuFeedback = () => { for (const motion of feedback.clear(menuWindow.webContents.id)) sendMotion(motion) }
  const mainNavigation = (_event: Electron.Event, _url: string, isInPlace: boolean, isMainFrame: boolean) => { if (isMainFrame && !isInPlace) clearMainFeedback() }
  const menuNavigation = (_event: Electron.Event, _url: string, isInPlace: boolean, isMainFrame: boolean) => { if (isMainFrame && !isInPlace) clearMenuFeedback() }
  mainContents.on('did-start-navigation', mainNavigation)
  menuWindow.webContents.on('did-start-navigation', menuNavigation)
  mainContents.on('render-process-gone', clearMainFeedback)
  menuWindow.webContents.on('render-process-gone', clearMenuFeedback)
  menuWindow.on('close',(event) => { event.preventDefault();hideMenu() })
  const activate = () => {
    if (!feedback.error) { openMenu(); return }
    const detail = feedback.error
    feedback.error = undefined
    sendMotion({ type: 'error', active: false })
    showMain()
    void dialog.showMessageBox(options.shell.window, { type: 'warning', title: 'HasarBotu · İşlem tamamlanamadı', message: 'Son işlem tamamlanamadı', detail, buttons: ['Tamam'] })
  }
  const updateDrag = () => {
    if (!drag) return
    const cursor = screen.getCursorScreenPoint()
    const dx = cursor.x - drag.cursor.x
    const dy = cursor.y - drag.cursor.y
    drag.moved ||= Math.hypot(dx, dy) >= 5
    if (drag.moved) {
      const previous = position
      move({ x: drag.origin.x + dx, y: drag.origin.y + dy })
      if (position.x !== previous.x || position.y !== previous.y) {
        sendMotion({ type: 'drag', x: Math.max(-1, Math.min(1, (position.x - previous.x) / 24)),
          dx: position.x - previous.x, dy: position.y - previous.y, elapsed: performance.now() - drag.startedAt })
      }
    }
  }
  const handleCommand = (event: IpcMainEvent, command: unknown) => {
    if (disposed || locked || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame
      || event.senderFrame?.url !== url || !isAssistantCommand(command)) return
    if (command === 'press') {
      if (!menuOpen) drag = { cursor: screen.getCursorScreenPoint(), origin: position, moved: false, startedAt: performance.now() }
    } else if (command === 'drag') updateDrag()
    else if (command === 'release') {
      if (!drag) { sendMotion({ type: 'release' }); return }
      updateDrag()
      const moved = drag.moved
      const startedAt = drag.startedAt
      drag = undefined
      sendMotion({ type: 'release' })
      if (moved) {
        persist()
        sendMotion({ type: 'edge', x: edge() })
      } else if (appearance.character !== 'cat' || performance.now() - startedAt < 360) activate()
    } else if (command === 'cancel') {
      if (drag?.moved) persist()
      drag = undefined
      sendMotion({ type: 'release' })
      leaveKeyboardMode()
    } else if (command === 'menu') openMenu()
    else if (command === 'activate') activate()
    else {
      move({ x: position.x + (command === 'left' ? -16 : command === 'right' ? 16 : 0),
        y: position.y + (command === 'up' ? -16 : command === 'down' ? 16 : 0) })
      persist()
      sendMotion({ type: 'edge', x: edge() })
    }
  }
  const onDisplayChange = () => { drag = undefined;sendMotion({ type: 'release' });hideMenu();move(position);persist() }
  const dispose = () => {
    if (disposed) return cleanup ?? Promise.resolve()
    disposed = true
    syncTyping()
    if (shortcutRegistered) globalShortcut.unregister(lockShortcut)
    ipcMain.removeHandler('hasarbotu:desktop-cat-get')
    ipcMain.removeHandler('hasarbotu:desktop-cat-set')
    ipcMain.removeHandler('hasarbotu:assistant-typing-get')
    ipcMain.removeHandler('hasarbotu:assistant-typing-set')
    ipcMain.removeListener('hasarbotu:assistant-key', handleCatKey)
    options.shell.window.removeListener('blur', clearCatKeys)
    persist()
    cleanup = positionStore.flush().catch(() => {
      console.warn('desktop assistant could not save final position')
    }).finally(() => { app.removeListener('before-quit', beforeQuit) })
    stopGaze()
    stopTopmostGuard()
    assistantSession.removeListener('will-download', denyDownload)
    menuWindow.webContents.session.removeListener('will-download', denyMenuDownload)
    ipcMain.removeListener('hasarbotu:assistant', handleCommand)
    ipcMain.removeListener('hasarbotu:assistant-menu',handleMenuAction)
    ipcMain.removeListener('hasarbotu:assistant-success', handleSuccess)
    ipcMain.removeListener('hasarbotu:assistant-feedback', handleFeedback)
    mainContents.removeListener('did-start-navigation', mainNavigation)
    menuWindow.webContents.removeListener('did-start-navigation', menuNavigation)
    mainContents.removeListener('render-process-gone', clearMainFeedback)
    menuWindow.webContents.removeListener('render-process-gone', clearMenuFeedback)
    ipcMain.removeHandler('hasarbotu:assistant-appearance')
    ipcMain.removeHandler('hasarbotu:open-case-folder')
    ipcMain.removeHandler('hasarbotu:touch-control')
    ipcMain.removeHandler('hasarbotu:touch-state')
    ipcMain.removeListener('hasarbotu:touch-state', handlePlayState)
    screen.removeListener('display-added', onDisplayChange)
    screen.removeListener('display-removed', onDisplayChange)
    screen.removeListener('display-metrics-changed', onDisplayChange)
    menu.closePopup()
    options.shell.window.removeListener('closed', dispose)
    tray?.destroy()
    if (!menuWindow.isDestroyed()) menuWindow.destroy()
    if (!window.isDestroyed()) window.destroy()
    return cleanup
  }
  const beforeQuit = (event: Electron.Event) => {
    event.preventDefault()
    if (quitRequested) return
    quitRequested = true
    void dispose().then(() => app.quit())
  }
  window.on('closed', dispose)
  menuWindow.on('closed',dispose)
  // Alt+F4 hides only the helper; the tray remains available to recover it.
  window.on('close', (event) => { event.preventDefault(); actions.hide() })
  options.shell.window.once('closed', dispose)
  // Hide-on-close helper windows must not cancel an explicit app quit/update.
  app.on('before-quit', beforeQuit)
  ipcMain.on('hasarbotu:assistant', handleCommand)
  ipcMain.on('hasarbotu:assistant-menu',handleMenuAction)
  ipcMain.on('hasarbotu:assistant-success', handleSuccess)
  ipcMain.on('hasarbotu:assistant-feedback', handleFeedback)
  ipcMain.handle('hasarbotu:assistant-appearance', handleAppearance)
  ipcMain.handle('hasarbotu:touch-control', handlePlayControl)
  ipcMain.handle('hasarbotu:open-case-folder', async (event, key: unknown, value: unknown, chooseRoot: unknown, expected: unknown) => {
    if (!trustedPlayUi(event)) throw new Error('Untrusted caller')
    const rootKey = storageRootKeySchema.parse(key)
    const folder = relativePathSchema.parse(value)
    const parsedIdentity = caseFolderIdentitySchema.safeParse(expected)
    if (!parsedIdentity.success) return 'folder_identity_unverified'
    const identity = parsedIdentity.data
    if (identity.kind === 'pcloud' && !identity.registrationId) return 'folder_identity_unverified'
    const settings = join(app.getPath('userData'), 'folder-root-' + Buffer.from(rootKey).toString('hex') + '.txt')
    async function directory(base: string) {
      if (!isAbsolute(base)) throw new Error('Invalid root')
      const canonical = await realpath(base)
      const target = await realpath(resolve(canonical, folder))
      const child = relative(canonical, target)
      if (!child || child.split(/[\\/]/)[0] === '..' || isAbsolute(child) || !(await stat(target)).isDirectory()) throw new Error('Invalid directory')
      return target
    }
    async function ownsFolder(target: string): Promise<boolean> {
      try {
        const marker = join(target, identity.kind === 'workspace' ? workspaceMarkerName : pcloudFolderMarkerName)
        const info = await lstat(marker)
        if (!info.isFile() || info.isSymbolicLink() || info.nlink > 1 || info.size > 512) return false
        const raw = JSON.parse(await readFile(marker, 'utf8'))
        if (identity.kind === 'workspace') {
          const data = workspaceMarkerSchema.safeParse(raw)
          return data.success && data.data.workspaceId === identity.workspaceId
        }
        const data = pcloudFolderMarkerSchema.safeParse(raw)
        return data.success && data.data.registrationId === identity.registrationId && data.data.sourceFolderId === identity.sourceFolderId
      } catch { return false }
    }
    if (chooseRoot !== true) {
      const saved = await readFile(settings, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return undefined
      })
      const roots = JSON.parse(process.env.HASARBOTU_AGENT_ROOTS || '{}')
      const configured = roots && Object.hasOwn(roots, rootKey) ? roots[rootKey] : undefined
      const candidates = new Set([saved, typeof configured === 'string' ? configured : undefined])
      let mismatch = false
      for (const root of candidates) {
        if (!root) continue
        const target = await directory(root).catch(() => undefined)
        if (!target) continue
        if (!await ownsFolder(target)) { mismatch = true; continue }
        if (await systemShell.openPath(target)) throw new Error('Folder could not be opened')
        return 'opened'
      }
      if (mismatch) return 'folder_identity_unverified'
      if (saved !== undefined || typeof configured === 'string') return 'folder_unavailable'
    }

    const selected = await dialog.showOpenDialog({ title: rootKey + ' için ana klasörü seçin', message: 'Bu ana klasör içinde aranacak konum: ' + folder, properties: ['openDirectory'] })
    const root = selected.filePaths[0]
    if (selected.canceled || !root) return 'cancelled'
    const target = await directory(root).catch(() => undefined)
    if (!target) return 'folder_unavailable'
    if (!await ownsFolder(target)) return 'folder_identity_unverified'
    if (await systemShell.openPath(target)) throw new Error('Folder could not be opened')
    const temporary = settings + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(temporary, root, { flag: 'wx' })
      await rename(temporary, settings)
    } finally {
      await rm(temporary, { force: true })
    }
    return 'opened'
  })
  ipcMain.handle('hasarbotu:touch-state', event => trustedPlayUi(event) ? playState : null)
  ipcMain.on('hasarbotu:touch-state', handlePlayState)
  screen.on('display-added', onDisplayChange)
  screen.on('display-removed', onDisplayChange)
  screen.on('display-metrics-changed', onDisplayChange)
  try {
    const icon = nativeImage.createFromPath(join(options.assetRoot, 'brand', 'logo-mark.png')).resize({ width: 20, height: 20 })
    if (icon.isEmpty()) throw new Error('desktop assistant tray icon missing')
    tray = new Tray(icon)
    tray.setToolTip('HasarBotu · Yardımcı')
    tray.setContextMenu(menu)
    tray.on('double-click', () => showMain())
    await window.loadURL(url)
    await readyToShow
    window.webContents.send('hasarbotu:assistant-appearance', appearance)
    applyCatSettings()
    options.shell.window.webContents.send('hasarbotu:appearance-ready')
    show()
  } catch (error) { await dispose(); throw error }
  return { window, menu, menuWindow, show, dispose }
}
