import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { getTestDisplay, seedTestAssistantPosition } from './test-display.mjs'
import { app, BrowserWindow, desktopCapturer, dialog, ipcMain, nativeTheme, screen, shell as systemShell } from 'electron'
import { mkdir, realpath, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { startDesktopShell } from '../../dist/main/shell.js'
import { startDesktopAssistant } from '../../dist/main/assistant.js'
import { startDesktopUpdates } from '../../dist/main/updates.js'
import { createStartupProgress } from '../../dist/main/startup-progress.js'
import { checkSkinRendering } from './assistant-skin-checks.mjs'
import { positionNativeTestCursor } from './native-pointer.mjs'

const checks = []
const check = (name, pass, facts) => { checks.push({ name, pass: Boolean(pass) }); if (!pass) throw new Error(facts ? `${name}: ${JSON.stringify(facts)}` : name) }
const until = async (predicate, description = 'assistant condition') => {
  const deadline = Date.now() + 5000
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`${description} timed out`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
// Draw the actual shipped poses at physical 2x resolution, including the sparse
// idle stretch, without waiting a minute or changing the production scheduler.
async function sampleGestures(withSkin = false) {
  const { BotEngine: OriginalEngine } = await import('/vendor/coucou/mochi/engine.js')
  const { AssistantSkinEngine } = await import('/desktop-assistant-appearance.js')
  const BotEngine = withSkin ? AssistantSkinEngine : OriginalEngine
  const { AssistantMotion } = await import('/desktop-assistant-motion.js')
  const original = Object.getOwnPropertyDescriptor(performance, 'now')
  let time = 0
  Object.defineProperty(performance, 'now', { configurable: true, value: () => time })
  try {
    let unclipped = true
    const leaks = []
    const tapKinds = new Set()
    const tapPixels = new Set()
    const idleKinds = ['dance', 'laugh', 'wink', 'blush', 'surprised', 'doze', 'yawn', 'stretch', 'wave', 'excited', 'play']
    let nauseaRendered = false, nauseaRecovered = false
    for (const kind of ['curious', 'stretch', 'drag', 'release', 'success', 'sleep', 'wake', 'working', 'error', 'notification', 'celebrate', 'surprised', 'edge', 'tap-0', 'tap-1', 'tap-2', 'tap-3', 'tap-4', 'tap-5', 'hold', 'dizzy', ...idleKinds.map(kind => 'idle-' + kind)]) {
      time = 0
      const bot = new BotEngine()
      if (withSkin) {
        const skin = document.createElement('canvas'); skin.width = skin.height = 120
        const texture = skin.getContext('2d')
        texture.fillStyle = '#001c58'; texture.fillRect(0, 0, 120, 120)
        texture.fillStyle = '#ffec00'; texture.fillRect(25, 0, 30, 120)
        bot.skin = skin
      }
      bot.bodyColor = [.937, .949, .98]
      bot.nextBlink = Infinity
      const motion = new AssistantMotion(bot, () => time, () => .5)
      if (kind === 'curious') motion.curious()
      if (kind === 'stretch') motion.stretch()
      if (kind === 'drag' || kind === 'release') { motion.press(); motion.drag(-1) }
      if (kind === 'release') {
        for (let i = 0; i < 10; i++) { time += 1000 / 60; bot.update(1 / 60) }
        motion.release()
      }
      if (kind === 'success') motion.success()
      if (kind === 'sleep' || kind === 'wake') { time = 120000; motion.tick() }
      if (kind === 'wake') { motion.press(); motion.release() }
      if (kind === 'working') { motion.work(true); time += 450; motion.tick() }
      if (['error', 'notification', 'celebrate', 'surprised'].includes(kind)) motion.react(kind)
      if (kind === 'edge') motion.edge(-1)
      if (kind.startsWith('idle-')) motion.idle(kind.slice(5))
      if (kind === 'hold') { motion.press(); time = 1900; motion.tick() }
      if (kind === 'dizzy') {
        motion.press()
        for (let step = 1; step <= 12; step++) {
          time = step * 40
          motion.drag(step % 2 ? 1 : -1, { dx: step % 2 ? 70 : -70, dy: 0, elapsed: time })
          motion.tick(); bot.update(.04)
        }
        if (!motion.dizzy) throw new Error('rapid shake failed to reach the drawing engine')
        motion.release()
      }
      if (kind.startsWith('tap-')) {
        for (let click = 0; click <= Number(kind.slice(4)); click++) {
          if (click > 0) for (let frame = 0; frame < 90; frame++) { time += 1000 / 60; bot.update(1 / 60) }
          motion.press()
          motion.release()
        }
        tapKinds.add(motion.lastTap)
      }
      const start = time
      for (const elapsed of [70, 180, 480, 1100, 1500, 2600, 4200]) {
        while (time - start < elapsed) { time += 1000 / 60; motion.tick(); bot.update(1 / 60) }
        const cell = document.createElement('canvas')
        cell.width = cell.height = 240
        const context = cell.getContext('2d')
        context.scale(2, 2)
        motion.draw(context, 120, 120)
        const pixels = context.getImageData(0, 0, 240, 240).data
        if (kind === 'dizzy' && elapsed === 480) {
          let green = 0, stars = 0
          for (let pixel = 0; pixel < pixels.length; pixel += 4) {
            if (pixels[pixel + 3] > 200 && pixels[pixel + 1] > pixels[pixel] + 8 && pixels[pixel + 1] > pixels[pixel + 2] + 8) green++
            if (pixels[pixel + 3] > 40 && pixels[pixel] > pixels[pixel + 1] + 20 && pixels[pixel + 1] > pixels[pixel + 2] + 60) stars++
          }
          nauseaRendered = green > 100 && stars > 10
        }
        if (kind === 'dizzy' && elapsed === 4200) nauseaRecovered = !motion.dizzy && bot.nausea === 0 && !bot.busy
        if (kind.startsWith('tap-') && elapsed === 180) {
          let signature = 0
          for (const value of pixels) signature = (Math.imul(signature, 31) + value) >>> 0
          tapPixels.add(signature)
        }
        let edgeFailure = false
        for (let i = 0; i < 240; i++) {
          if (pixels[(i * 240) * 4 + 3] || pixels[(i * 240 + 239) * 4 + 3]
            || pixels[i * 4 + 3] || pixels[(239 * 240 + i) * 4 + 3]) {
            unclipped = false
            if (!edgeFailure && leaks.length < 8) leaks.push({ kind, elapsed, scene: motion.play.scene?.definition.id, tilt: bot.tilt, sx: bot.sx, sy: bot.sy, nausea: bot.nausea })
            edgeFailure = true
          }
        }
      }
    }
    return { unclipped, nauseaRendered, nauseaRecovered, distinctTapKinds: tapKinds.size, distinctTapDraws: tapPixels.size, leaks }
  } finally {
    if (original) Object.defineProperty(performance, 'now', original)
    else delete performance.now
  }
}
async function checkCatDesk(shell, win, menu) {
  shell.window.show()
  shell.window.focus()
  await until(() => shell.window.isFocused(), 'cat desk uses the focused HasarBotu window')
  check('trusted appearance switches to the Cat', await shell.window.webContents.executeJavaScript(`window.hasarbotuAppearance.set({
    scheme: 'system', textSize: 'normal', accentColor: '#fa36ab', characterColor: '#f4f4f4',
    reduceMotion: false, character: 'cat', catCoat: 'blue-gray'
  })`))
  await until(() => win.webContents.executeJavaScript('document.querySelector("#assistant").dataset.character === "cat"'), 'Cat character renders')
  await win.webContents.executeJavaScript(`(async () => {
    const { catKeyboard, catKeySlot } = await import('/desktop-assistant-cat-motion.js');
    window.deskEvents = []; window.hasarbotuAssistant.onDeskInput((kind, value, label) => window.deskEvents.push([kind, value, label]));
    window.deskPixel = (x, y) => {
      const canvas = document.querySelector('canvas'), ratio = canvas.width / 120
      const data = canvas.getContext('2d').getImageData(Math.round(x * ratio), Math.round(y * ratio), 1, 1).data
      return data[0] > 175 && data[1] < 140 && data[0] - data[2] > 16 && data[2] - data[1] > 42
    };
    window.deskRegion = (x, y, width, height) =>
      Array.from({ length: width }, (_, dx) => x + dx).some(column =>
        Array.from({ length: height }, (_, dy) => y + dy).some(row => deskPixel(column, row)));
    window.deskKeyLit = slot => {
      const cap = catKeyboard.find(key => key.slot === catKeySlot(slot));
      const x = Math.floor(cap.x), y = Math.ceil(cap.y);
      return deskRegion(x, y, Math.ceil(cap.x + cap.width) - x, Math.floor(cap.y + cap.height + .65) - y + 1);
    };
    window.keycapColors = slots => {
      const canvas = document.querySelector('canvas'), ratio = canvas.width / 120;
      const ctx = canvas.getContext('2d');
      return slots.map(slot => {
        const { x, y, width, height } = catKeyboard.find(key => key.slot === slot);
        return [...ctx.getImageData(Math.floor((x + width / 2) * ratio), Math.floor((y + height / 2) * ratio), 1, 1).data]
          .slice(0, 3).join(',');
      });
    };
    window.visibleKeyBadge = () => {
      const badge = document.querySelector('#assistant-key-badge');
      const style = getComputedStyle(badge), rect = badge.getBoundingClientRect();
      return !badge.hidden && Number(style.opacity) > .7 && style.display !== 'none' &&
        rect.width > 0 && rect.x >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight
        ? badge.textContent : '';
    };
    window.rgbPixels = () => {
      const canvas = document.querySelector('canvas'), ratio = canvas.width / 120;
      const ctx = canvas.getContext('2d');
      return [[20, 95], [62, 111]].map(([x, y]) =>
        [...ctx.getImageData(Math.round(x * ratio), Math.round(y * ratio), 1, 1).data].slice(0, 3).join(','));
    };
    window.catTorsoRow = () => {
      const canvas = document.querySelector('#mochi'), ratio = canvas.width / 120;
      const ctx = canvas.getContext('2d');
      return [...ctx.getImageData(Math.round(39 * ratio), Math.round(77 * ratio), Math.round(44 * ratio), 1).data].join(',');
    };
    window.catDeskEdge = () => {
      const canvas = document.querySelector('#mochi'), ratio = canvas.width / 120;
      const ctx = canvas.getContext('2d');
      return [...ctx.getImageData(Math.round(40 * ratio), Math.round(116 * ratio), Math.max(1, Math.round(40 * ratio)), 1).data].join(',');
    };
  })()`)
  const main = shell.window.webContents
  await main.executeJavaScript(`(() => { const field = document.createElement('input'); field.id = 'cat-desk-test'; document.body.append(field); field.focus() })()`)
  main.debugger.attach('1.3')
  const keyboard = async (type, code, key, virtualKey = key.toUpperCase().charCodeAt(0), modifiers = 0) => main.debugger.sendCommand('Input.dispatchKeyEvent', {
    type, code, key, modifiers, windowsVirtualKeyCode: virtualKey, ...(type === 'keyDown' && key.length === 1 && !modifiers ? { text: key } : {})
  })
  const badgeIs = label => until(() => win.webContents.executeJavaScript(`visibleKeyBadge() === ${JSON.stringify(label)}`),
    `visible Cat badge reads ${label}`)
  const captureCat = async name => {
    if (process.env.HB_CAPTURE_SCREENSHOTS !== '1') return
    await new Promise(resolve => setTimeout(resolve, 180))
    await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, name), (await win.webContents.capturePage()).toPNG())
  }
  try {
    await captureCat('cat-seated.png')
    const scene = await win.webContents.executeJavaScript(`(() => {
        const canvas = document.querySelector('#mochi'), ratio = canvas.width / 120;
        const ctx = canvas.getContext('2d');
        const pixel = (x, y) => ctx.getImageData(Math.round(x * ratio), Math.round(y * ratio), 1, 1).data;
        return {
          head: [[54, 46], [66, 46]].map(([x, y]) => [...pixel(x, y)]),
          body: [...pixel(60, 81)], desk: [...pixel(25, 112)], pad: [...pixel(27, 101)],
        };
      })()`)
    const { head, body, desk, pad } = scene
    check('the Cat keeps the round reference face visible above the desk',
      head.every(([r, g, b, a]) => r === 133 && g === 151 && b === 172 && a === 255) && body[3] === 255 &&
      desk[0] > 215 && desk[1] > 180 && desk[1] < desk[0] && desk[2] < desk[1] &&
      pad[0] > 234 && pad[1] < 244 && pad[2] > 217, scene)
    check('Cat keyboard shows separate colors for letters, numbers, modifiers and Space',
      await win.webContents.executeJavaScript(`new Set(keycapColors([30, 5, 74, 57])).size === 4 &&
        keycapColors([30])[0] === keycapColors([36])[0] && !deskKeyLit(30) && !deskKeyLit(57)`))
    const rgb = await win.webContents.executeJavaScript('rgbPixels()')
    await keyboard('keyDown', 'KeyA', 'a')
    await badgeIs('a')
    await keyboard('keyDown', 'KeyJ', 'j')
    await badgeIs('j')
    await until(() => win.webContents.executeJavaScript(`rgbPixels().every((value, index) => value !== ${JSON.stringify(rgb)}[index])`),
      'keyboard and mouse RGB pixels change during typing')
    check('A and J render as text and both devices animate RGB', true)
    await until(() => win.webContents.executeJavaScript('window.deskEvents.some(e => e[0] === "key" && e[1] === 30 && e[2] === "a") && window.deskEvents.some(e => e[0] === "key" && e[1] === 36 && e[2] === "j")'), 'real A and J press reaches the cat with their labels')
    await captureCat('cat-desk-typing.png')
    await until(() => win.webContents.executeJavaScript('deskKeyLit(30) && deskKeyLit(36)'), 'both physical keys light at once')
    check('overlapping A and J light independent physical keys without consuming text', await main.executeJavaScript('document.querySelector("#cat-desk-test").value === "aj"'))
    await keyboard('keyUp', 'KeyA', 'a')
    await until(() => win.webContents.executeJavaScript('!deskKeyLit(30) && deskKeyLit(36)'), 'releasing A leaves J held')
    await keyboard('keyUp', 'KeyJ', 'j')
    await until(() => win.webContents.executeJavaScript('!deskKeyLit(36)'), 'releasing J settles the board')
    await keyboard('keyDown', 'Space', ' ')
    await badgeIs('Space')
    await until(() => win.webContents.executeJavaScript('deskKeyLit(57)'), 'Space lights the physical key')
    check('Space lights the centered key and shows its own visible badge', true)
    await captureCat('cat-space-rgb.png')
    await keyboard('keyUp', 'Space', ' ')
    await keyboard('keyDown', 'ArrowLeft', 'ArrowLeft', 37)
    await keyboard('keyUp', 'ArrowLeft', 'ArrowLeft', 37)
    await until(() => win.webContents.executeJavaScript('window.deskEvents.some(e => e[1] === 91 && e[2] === "←")'), 'the arrow cluster receives its own physical key')
    check('navigation keys light their own position and receive labels', true)
    await keyboard('keyDown', 'ControlLeft', 'Control', 17, 2)
    await keyboard('keyDown', 'ShiftLeft', 'Shift', 16, 10)
    await keyboard('rawKeyDown', 'KeyS', 'S', 83, 10)
    await badgeIs('Ctrl+Shift+S')
    check('Ctrl+Shift+S renders its complete label', true)
    await captureCat('cat-key-chord.png')
    await keyboard('keyUp', 'KeyS', 'S', 83, 10)
    await keyboard('keyUp', 'ShiftLeft', 'Shift', 16, 2)
    await keyboard('keyUp', 'ControlLeft', 'Control', 17)
    await keyboard('keyDown', 'KeyO', 'ş', 222)
    await badgeIs('ş')
    await keyboard('keyUp', 'KeyO', 'ş', 222)
    await keyboard('keyDown', 'Numpad9', '9', 105)
    await badgeIs('Num 9')
    await until(() => win.webContents.executeJavaScript('deskKeyLit(100) && !deskKeyLit(10)'), 'numeric 9 lights the keypad without lighting the main row')
    check('numeric 9 and the main row use separate physical targets', true)
    await keyboard('keyUp', 'Numpad9', '9', 105)
    await until(() => win.webContents.executeJavaScript('window.deskEvents.some(e => e[2] === "ş") && window.deskEvents.some(e => e[2] === "Num 9")'), 'layout characters and keypad are distinguished')
    check('localized layout characters and keypad have distinct labels', true)
    const events = await win.webContents.executeJavaScript('window.deskEvents.filter(e => e[0] === "key").length')
    await main.executeJavaScript(`(() => { const field = document.querySelector('#cat-desk-test'); field.type = 'password'; field.value = ''; field.focus() })()`)
    await keyboard('keyDown', 'KeyA', 'a')
    await keyboard('keyUp', 'KeyA', 'a')
    await new Promise(resolve => setTimeout(resolve, 120))
    check('password fields produce no cat key events', await main.executeJavaScript('document.querySelector("#cat-desk-test").value === "a"') &&
      await win.webContents.executeJavaScript(`window.deskEvents.filter(e => e[0] === "key").length === ${events}`))
  } finally {
    main.debugger.detach()
    await main.executeJavaScript('document.querySelector("#cat-desk-test")?.remove()')
  }
  await menu.loadURL(shell.origin + '/touch-assistant')
  menu.show()
  menu.focus()
  try {
    await until(() => menu.isFocused(), 'quick actions accepts keyboard focus')
    menu.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F7' })
    menu.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F7' })
    await badgeIs('F7')
    check('quick actions routes key labels to Cat', true)
  } finally {
    menu.hide()
    shell.window.focus()
  }
  await badgeIs('F7')
  await until(() => win.webContents.executeJavaScript('document.querySelector("#assistant-key-badge").hidden'), 'key badge fades clear')
  const restingTorso = await win.webContents.executeJavaScript('catTorsoRow()')
  const restingEdge = await win.webContents.executeJavaScript('catDeskEdge()')
  win.webContents.send('hasarbotu:assistant-mouse', 1)
  await until(() => win.webContents.executeJavaScript(`window.deskEvents.some(e => e[0] === 'mouse' && e[1] === 1) &&
    deskRegion(21, 102, 4, 4)`), 'left mouse press lights the Cat-facing mouse’s left button')
  await until(() => win.webContents.executeJavaScript(`catTorsoRow() !== ${JSON.stringify(restingTorso)}`), 'the Cat shifts its torso toward the mouse')
  check('the torso moves above a fixed desk edge',
    await win.webContents.executeJavaScript(`catDeskEdge() === ${JSON.stringify(restingEdge)}`))
  check('left click changes the cat mouse drawing', true)
  await captureCat('cat-mouse-paw.png')
  for (const buttons of [2, 4, 8, 16, 31]) {
    win.webContents.send('hasarbotu:assistant-mouse', buttons)
    await until(() => win.webContents.executeJavaScript(`window.deskEvents.some(e => e[0] === 'mouse' && e[1] === ${buttons})`),
      'mouse buttons reach the cat: ' + buttons)
    if (buttons === 2) {
      await until(() => win.webContents.executeJavaScript('deskRegion(16, 102, 4, 4) && !deskRegion(21, 102, 4, 4)'),
        'right mouse press lights the Cat-facing mouse’s right button only')
    }
  }
  check('the isolated Cat receives all five buttons and overlapping presses', true)
  if (process.platform === 'win32' && process.env.HB_CAT_NATIVE_POINTER === '1') {
    const wheel = `Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class CatTestWheel {
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, int amount, System.UIntPtr extra);
}
'@
[CatTestWheel]::mouse_event(0x800, 0, 0, 120, [UIntPtr]::Zero)`
    await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(wheel, 'utf16le').toString('base64')], { windowsHide: true, timeout: 7000 })
    await until(() => win.webContents.executeJavaScript('window.deskEvents.some(e => e[0] === "wheel" && e[1] === -1)'), 'the real Windows wheel reaches the Cat as direction only')
    check('native Windows wheel animates the Cat mouse', true)
  }
  win.webContents.send('hasarbotu:assistant-mouse', 0)
  if (process.platform === 'win32' && process.env.HB_CAT_NATIVE_POINTER === '1') {
    const savedPoint = screen.getCursorScreenPoint()
    const displays = screen.getAllDisplays()
    await win.webContents.executeJavaScript(`window.catGaze = []; window.hasarbotuAssistant.onGaze(value => window.catGaze.push({ ...value, at: Date.now() })); undefined`)
    const crossings = []
    try {
      for (const display of displays) {
        const { x, y, width, height } = display.workArea
        const target = { x: x + Math.round(width / 2), y: y + Math.round(height / 2) }
        await positionNativeTestCursor({ x: target.x - 60, y: target.y })
        await until(() => win.webContents.executeJavaScript('window.catGaze.some(value => value.moved)'), 'native cursor is visible to the Cat')
        const before = await win.webContents.executeJavaScript('window.catGaze.length')
        const { observed } = await positionNativeTestCursor(target)
        const lookup = `window.catGaze.slice(${before}).find(value => value.moved && value.dx > 0 && value.at >= ${observed.movedAt - 1})?.at`
        await until(() => win.webContents.executeJavaScript(lookup), 'mouse motion on each physical screen reaches the Cat')
        const receivedAt = await win.webContents.executeJavaScript(lookup)
        crossings.push({ scale: display.scaleFactor, x: display.bounds.x, inputToRendererMs: Math.max(0, receivedAt - observed.movedAt) })
      }
      check('native mouse motion on each enumerated monitor reaches the Cat', crossings.length === displays.length)
      await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, 'cat-desktop-monitors.json'), JSON.stringify(crossings))
    } finally {
      await positionNativeTestCursor(savedPoint, { verify: false })
    }
  }
  if (process.platform === 'win32' && process.env.HB_CAT_EXTERNAL_ACTIVITY === '1') {
    const other = new BrowserWindow({ width: 240, height: 160, show: false, autoHideMenuBar: true })
    try {
      await win.webContents.executeJavaScript(`window.catActivity = []; window.hasarbotuAssistant.onPaw(side => window.catActivity.push(side)); undefined`)
      check('desktop activity is opt-in', await main.executeJavaScript('window.hasarbotuCatTyping.get()') === false)
      await main.executeJavaScript('window.hasarbotuCatTyping.set(true)')
      await other.loadURL('about:blank')
      other.show()
      other.focus()
      await until(() => other.isFocused(), 'external test window is foreground')
      const hwnd = other.getNativeWindowHandle().readBigUInt64LE().toString()
      const command = `Add-Type 'using System;using System.Runtime.InteropServices;public static class TestKey{[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll")] public static extern void keybd_event(byte key,byte scan,uint flags,UIntPtr info);}'; if ([TestKey]::GetForegroundWindow().ToInt64() -ne ${hwnd}) { exit 2 }; [TestKey]::keybd_event(119,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 70; [TestKey]::keybd_event(119,0,2,[UIntPtr]::Zero)`
      await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], { windowsHide: true, timeout: 7000 })
      await until(() => win.webContents.executeJavaScript('window.catActivity.length > 0'), 'native activity reaches the Cat outside HasarBotu')
      check('external activity signal contains no key data or visible badge', await win.webContents.executeJavaScript('window.catActivity.every(side => side === "left" || side === "right") && !window.deskEvents.some(event => event[2] === "F8") && document.querySelector("#assistant-key-badge").hidden'))
    } finally {
      other.destroy()
      await main.executeJavaScript('window.hasarbotuCatTyping.set(false)')
      shell.window.focus()
    }
  }
  const desktop = win.webContents
  const hadDebugger = desktop.debugger.isAttached()
  if (!hadDebugger) desktop.debugger.attach('1.3')
  try {
    const sample = 'document.querySelector("canvas").toDataURL()'
    const resting = await desktop.executeJavaScript(sample)
    await desktop.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: 60, y: 52, button: 'left', buttons: 1, clickCount: 1 })
    await new Promise(resolve => setTimeout(resolve, 500))
    const held = await desktop.executeJavaScript(sample)
    check('holding the cat head produces a visible reaction', held !== resting)
    if (process.env.HB_CAPTURE_SCREENSHOTS === '1') await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, 'cat-head-hold.png'), (await desktop.capturePage()).toPNG())
    await desktop.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 60, y: 52, button: 'left', buttons: 0, clickCount: 1 })
    await until(() => desktop.executeJavaScript(`${sample} !== ${JSON.stringify(held)}`), 'head reaction releases')
  } finally {
    if (!hadDebugger) desktop.debugger.detach()
  }
}

async function checkCatSleep(win) {
  const contents = win.webContents
  const tail = `(() => {
    const canvas = document.querySelector('#mochi'), scale = canvas.width / 120;
    const pixels = canvas.getContext('2d').getImageData(
      Math.round(17 * scale), Math.round(49 * scale), Math.round(13 * scale), Math.round(17 * scale));
    return [...pixels.data].join(',');
  })()`
  const firstTail = await contents.executeJavaScript(tail)
  await until(async () => await contents.executeJavaScript(tail) !== firstTail, 'Cat tail sways while awake')
  await contents.executeJavaScript(`(() => {
    const button = document.querySelector('#assistant');
    const timeout = window.setTimeout;
    window.setTimeout = (fn, ms, ...args) => timeout(fn, ms === 30000 ? 150 : ms, ...args);
    try { button.click(); } finally { window.setTimeout = timeout; }
    window.catYawn = () => {
      const canvas = document.querySelector('#mochi'), ratio = canvas.width / 120;
      const pixel = canvas.getContext('2d').getImageData(Math.round(60 * ratio), Math.round(60 * ratio), 1, 1).data;
      return pixel[0] === 90 && pixel[1] === 70 && pixel[2] === 76 && button.dataset.sleeping === 'false';
    };
  })()`)
  await until(() => contents.executeJavaScript('catYawn()'), 'Cat opens its mouth before sleeping')
  const capture = async name => {
    if (process.env.HB_CAPTURE_SCREENSHOTS === '1') {
      await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, name), (await contents.capturePage()).toPNG())
    }
  }
  await capture('cat-before-sleep.png')
  await until(() => contents.executeJavaScript('document.querySelector("#assistant").dataset.sleeping === "true"'), 'Cat curls up and sleeps')
  const tuckedTail = await contents.executeJavaScript(tail)
  await new Promise(resolve => setTimeout(resolve, 250))
  check('the sleeping Cat keeps the tail still', await contents.executeJavaScript(tail) === tuckedTail)
  await capture('cat-asleep.png')
  contents.send('hasarbotu:assistant-gaze', { x: -.6, y: .4, moved: true })
  await until(() => contents.executeJavaScript('document.querySelector("#assistant").dataset.sleeping === "false"'), 'Cat wakes on pointer motion')
  await capture('cat-waking.png')
  check('visible yawn, curl and wake run in Windows Electron', true)
}

async function checkCatPreferences(shell, assistant) {
  const main = shell.window.webContents, win = assistant.window
  const before = await main.executeJavaScript('window.hasarbotuDesktopCat.get()')
  const next = {
    ...before, coat: 'siamese', mini: true, opacity: 65, greenScreen: true, hideFromCapture: true, palette: 'Deneme',
    palettes: [{ name: 'Deneme', colors: { fur: '#fff0dc', eyes: '#97daf0', keyboard: '#ff88aa', mouse: '#ffffaa' } }],
  }
  try {
    const legacy = { ...before }
    delete legacy.hideFromCapture
    check('older Cat settings still load without capture protection', await main.executeJavaScript(
      `window.hasarbotuDesktopCat.set(${JSON.stringify(legacy)})`) &&
      !await main.executeJavaScript('window.hasarbotuDesktopCat.get().then(settings => settings.hideFromCapture)'))
    check('Cat settings reject a missing active palette', !await main.executeJavaScript(
      `window.hasarbotuDesktopCat.set(${JSON.stringify({ ...next, palette: 'Bilinmiyor' })})`))
    check('trusted Cat settings save locally', await main.executeJavaScript(`window.hasarbotuDesktopCat.set(${JSON.stringify(next)})`))
    await until(() => win.webContents.executeJavaScript(`(() => {
      const button = document.querySelector('#assistant');
      return button.getBoundingClientRect().width === 90 && getComputedStyle(button).opacity === '0.65'
        && getComputedStyle(document.body).backgroundColor === 'rgb(0, 255, 0)';
    })()`), 'the Cat window renders the mini size, opacity and green screen')
    check('native Cat window is 90px and its chroma background is fully green', win.getBounds().width === 90 && win.getOpacity() === 1)
    if (process.platform === 'win32') {
      check('capture protection applies only to the visible Cat window',
        win.isVisible() && win.isContentProtected() && !shell.window.isContentProtected() && !assistant.menuWindow.isContentProtected())
      if (process.env.HB_CAT_NATIVE_CAPTURE === '1') {
        const handle = win.getNativeWindowHandle()
        const hwnd = handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE()
        const command = `Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CatCaptureCheck {
  [DllImport("user32.dll", SetLastError=true)]
  public static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
}
'@
$affinity = [uint32]0
if (![CatCaptureCheck]::GetWindowDisplayAffinity([IntPtr]::new([long]${hwnd}), [ref]$affinity)) { exit 2 }
$affinity`
        const { stdout } = await promisify(execFile)('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64'),
        ], { windowsHide: true, timeout: 7000 })
        check('Windows reports WDA_EXCLUDEFROMCAPTURE on the visible Cat', stdout.trim() === '17')
        const greenInScreenCapture = async () => {
          const bounds = win.getBounds()
          const display = screen.getDisplayMatching(bounds)
          const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: {
            width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor),
          } })
          const thumbnail = sources.find(source => source.display_id === String(display.id))?.thumbnail
          if (!thumbnail || thumbnail.isEmpty()) throw new Error('Cat test display capture is unavailable')
          const { width, height } = thumbnail.getSize()
          const sx = width / display.bounds.width, sy = height / display.bounds.height
          const crop = thumbnail.crop({
            x: Math.round((bounds.x - display.bounds.x + 3) * sx),
            y: Math.round((bounds.y - display.bounds.y + 3) * sy),
            width: Math.round(12 * sx), height: Math.round(12 * sy),
          }).toBitmap()
          return crop.some((value, offset) => offset % 4 === 1 && value > 240 && crop[offset - 1] < 15 && crop[offset + 1] < 15)
        }
        await until(async () => !await greenInScreenCapture(), 'protected Cat stays out of full-display capture')
        await main.executeJavaScript(`window.hasarbotuDesktopCat.set(${JSON.stringify({ ...next, hideFromCapture: false })})`)
        await until(greenInScreenCapture, 'the same screen capture sees the Cat with protection disabled')
        await main.executeJavaScript(`window.hasarbotuDesktopCat.set(${JSON.stringify(next)})`)
        check('full Windows screen capture excludes the Cat only while protection is enabled', true)
      }
    }
    const lock = assistant.menu.getMenuItemById('cat-click-through')
    check('tray exposes a click-through toggle while Cat is active', Boolean(lock?.enabled))
    lock.click({ ...lock, checked: true }, win, {})
    check('tray click-through toggle records the locked state', lock.checked)
    lock.click({ ...lock, checked: false }, win, {})
    check('tray click-through toggle can unlock the window', !lock.checked)
    if (process.env.HB_CAPTURE_SCREENSHOTS === '1') {
      await new Promise(resolve => setTimeout(resolve, 100))
      await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, 'cat-mini-green-screen.png'), (await win.webContents.capturePage()).toPNG())
    }
    const saved = JSON.parse(await readFile(join(app.getPath('userData'), 'desktop-cat.json'), 'utf8'))
    check('named palette and window preferences reach the restart file', JSON.stringify(saved) === JSON.stringify(next))
  } finally {
    await main.executeJavaScript(`window.hasarbotuDesktopCat.set(${JSON.stringify(before)})`)
  }
  if (process.platform === 'win32') check('restoring Cat settings disables capture protection', !win.isContentProtected())
}

app.enableSandbox()
// Keep the harness alive until the result file has finished writing.
app.on('window-all-closed', () => {})
void app.whenReady().then(async () => {
  let shell
  let assistant
  try {
    const progress = await createStartupProgress()
    check('startup feedback is visible before any API connection or shell exists', progress.window.isVisible())
    check('startup feedback explains the initial connection', await progress.window.webContents.executeJavaScript('document.body.textContent.includes("Sunucuya bağlanılıyor")'))
    await progress.update('configuring')
    check('startup feedback explains possible Windows approval', await progress.window.webContents.executeJavaScript('document.body.textContent.includes("Windows izin ekranı")'))
    const startupPreferences = progress.window.webContents.getLastWebPreferences()
    check('startup page is isolated and has no preload', startupPreferences.sandbox && !startupPreferences.nodeIntegration && !startupPreferences.preload)
    progress.hide()
    check('gate prompts can hide the progress window without losing the startup lifecycle', !progress.window.isVisible() && !progress.window.isDestroyed())
    shell = await startDesktopShell({ apiOrigin: 'http://127.0.0.1:1', assetRoot: process.env.HB_ASSISTANT_ASSETS, show: false })
    progress.dispose()
    check('startup progress is destroyed after the real shell exists', progress.window.isDestroyed())
    startDesktopUpdates(shell, 'http://127.0.0.1:1')
    check('sandbox main preload can check updates; development install stays disabled', await shell.window.webContents.executeJavaScript('window.hasarbotuUpdates.check().then(state => !state.supported && state.phase === "disabled")'))
    const options = { shell, assetRoot: process.env.HB_ASSISTANT_ASSETS, userDataPath: app.getPath('userData'), quit: () => {} }
    seedTestAssistantPosition()
    assistant = await startDesktopAssistant(options)
    if (process.env.HB_ASSISTANT_CAT_ONLY === '1') {
      assistant.show()
      await checkCatDesk(shell, assistant.window, assistant.menuWindow)
      await checkCatSleep(assistant.window)
      await checkCatPreferences(shell, assistant)
      return
    }
    const rootKey = 'test-office'
    const relativePath = '2026 OFİS/_EKSİK DOSYALAR/34TST501'
    const identity = { kind: 'workspace', workspaceId: '01900000-0000-7000-8000-000000000501' }
    const writeMarker = (base, workspaceId = identity.workspaceId) => writeFile(join(base, relativePath, '.hasarbotu-workspace.json'),
      JSON.stringify({ schemaVersion: 'hasarbotu-workspace/1', workspaceId }))
    const root = join(options.userDataPath, 'synced-drive')
    const settings = join(options.userDataPath, 'folder-root-' + Buffer.from(rootKey).toString('hex') + '.txt')
    const openFolder = (chooseRoot = false, expectedIdentity = identity) => shell.window.webContents.executeJavaScript(
      `window.hasarbotuFolders.open(${JSON.stringify(rootKey)}, ${JSON.stringify(relativePath)}, ${chooseRoot}, ${JSON.stringify(expectedIdentity)})`)
    const originalPicker = dialog.showOpenDialog
    const originalOpen = systemShell.openPath
    let prompts = 0
    const opened = []
    let pickedRoot = root
    dialog.showOpenDialog = async () => { prompts++; return { canceled: false, filePaths: [pickedRoot] } }
    systemShell.openPath = async path => { opened.push(path); return '' }
    try {
      await mkdir(root)
      await writeFile(settings, root)
      check('an unsynced case folder does not prompt for the saved root', await openFolder() === 'folder_unavailable' && prompts === 0 && opened.length === 0)
      check('the saved root survives an unsynced case folder', await readFile(settings, 'utf8') === root)
      await mkdir(join(root, relativePath), { recursive: true })
      await writeMarker(root, '01900000-0000-7000-8000-000000000502')
      check('an existing folder for another case is never opened', await openFolder() === 'folder_identity_unverified' && prompts === 0 && opened.length === 0)
      await writeMarker(root)
      check('the same case opens once the folder arrives on disk', await openFolder() === 'opened' && opened[0] === await realpath(join(root, relativePath)) && prompts === 0)
      pickedRoot = join(options.userDataPath, 'other-drive')
      await mkdir(pickedRoot)
      check('an explicitly picked root without the case preserves the saved mapping',
        await openFolder(true) === 'folder_unavailable' && prompts === 1 && opened.length === 1 && await readFile(settings, 'utf8') === root)
      await mkdir(join(pickedRoot, relativePath), { recursive: true })
      await writeMarker(pickedRoot)
      check('an explicitly picked root with the case opens and replaces the saved mapping',
        await openFolder(true) === 'opened' && prompts === 2 && opened[1] === await realpath(join(pickedRoot, relativePath)) && await readFile(settings, 'utf8') === pickedRoot)
      const legacyIdentity = { kind: 'pcloud', registrationId: '01900000-0000-7000-8000-000000000503', sourceFolderId: '99' }
      const legacyMarker = join(pickedRoot, relativePath, '.hasarbotu-pcloud-folder.json')
      const writeLegacyMarker = (sourceFolderId) => writeFile(legacyMarker, JSON.stringify({
        schemaVersion: 'hasarbotu-pcloud-folder/1', registrationId: legacyIdentity.registrationId, sourceFolderId,
      }))
      check('legacy pCloud folder waits for its synced identity marker', await openFolder(false, legacyIdentity) === 'folder_identity_unverified' && opened.length === 2)
      await writeLegacyMarker('98')
      check('legacy pCloud folder rejects another pCloud source ID', await openFolder(false, legacyIdentity) === 'folder_identity_unverified' && opened.length === 2)
      await writeLegacyMarker(legacyIdentity.sourceFolderId)
      check('legacy pCloud folder opens only with the expected registry and source IDs', await openFolder(false, legacyIdentity) === 'opened' && opened.length === 3)
    } finally {
      dialog.showOpenDialog = originalPicker
      systemShell.openPath = originalOpen
    }
    check('shortcut React workspace is not loaded before the first menu request', assistant.menuWindow.webContents.getURL() === '')
    const win = assistant.window
    if (app.commandLine.hasSwitch('force-prefers-reduced-motion')) check('system reduced-motion fixture reaches the real renderer', await win.webContents.executeJavaScript('matchMedia("(prefers-reduced-motion: reduce)").matches'))
    // Animation cases must set their media preference before the first pixel or gaze sample.
    win.webContents.debugger.attach('1.3')
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
    await until(() => win.webContents.executeJavaScript('!matchMedia("(prefers-reduced-motion: reduce)").matches'))
    await win.webContents.executeJavaScript(`window.canvasSignature = () => {
      const canvas = document.querySelector('canvas')
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      let hash = 0
      for (const value of pixels) hash = (Math.imul(hash, 31) + value) >>> 0
      return hash
    }; undefined`)
    check('isolated character cannot invoke installation', await win.webContents.executeJavaScript('typeof window.hasarbotuUpdates === "undefined"'))
    const appearance = { scheme: 'dark', accentColor: '#15803d', characterColor: '#b9e7c8', textSize: 'large', reduceMotion: true }
    await until(() => win.webContents.executeJavaScript('document.querySelector("button").style.getPropertyValue("--assistant-focus") !== ""'), 'initial appearance ready')
    const beforePalette = await win.webContents.executeJavaScript('window.canvasSignature()')
    check('trusted main frame can publish appearance', await shell.window.webContents.executeJavaScript(`window.hasarbotuAppearance.set(${JSON.stringify(appearance)})`))
    await until(() => win.webContents.executeJavaScript('document.querySelector("button").style.getPropertyValue("--assistant-focus") === "#15803d"'), 'personalized character color')
    const afterPalette = await win.webContents.executeJavaScript('window.canvasSignature()')
    check('appearance changes actual character pixels', beforePalette !== afterPalette)
    const colorCursor = screen.getCursorScreenPoint()
    const colorBounds = win.getBounds()
    const colorPointer = await positionNativeTestCursor({ x: colorBounds.x + 60, y: colorBounds.y - 1 })
    try {
    // Color acceptance uses a real upward pointer position. A user's downward
    // gaze correctly moves the eyes outside the neutral-pose sample region.
    const colors = [
      ['#000000', '#ffffff'], ['#ffffff', '#111111'], ['#ff0000', '#111111'],
      ['#00ff00', '#111111'], ['#0000ff', '#ffffff'], ['#ffff00', '#111111'],
      ['#00ffff', '#111111'], ['#ff00ff', '#111111'], ['#ff8000', '#111111'],
      ['#808080', '#111111'], ['#4a82b7', '#111111'], ['#eff2fa', '#111111'],
    ]
    for (const reduceMotion of [true, false]) {
      for (const [characterColor, eyeColor] of colors) {
        await shell.window.webContents.executeJavaScript(`window.hasarbotuAppearance.set(${JSON.stringify({ ...appearance, characterColor, reduceMotion })})`)
        const [body, eyes] = [characterColor, eyeColor].map(color => [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)))
        // Read the shipped Canvas output, including the animated and neutral engines.
        await until(() => win.webContents.executeJavaScript(`(() => {
          const canvas = document.querySelector('canvas')
          const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
          const count = rgb => {
            let matches = 0
            for (let i = 0; i < pixels.length; i += 4) {
              if (pixels[i] === rgb[0] && pixels[i + 1] === rgb[1] && pixels[i + 2] === rgb[2] && pixels[i + 3] === 255) matches++
            }
            return matches
          }
          return count(${JSON.stringify(body)}) > 500 && count(${JSON.stringify(eyes)}) > 10
        })()`), `exact body and contrasting eyes ${characterColor}, reduced motion ${reduceMotion}`)
        check(`exact body and contrasting eyes ${characterColor}, reduced motion ${reduceMotion}`, true)
        if (process.env.HB_CAPTURE_SCREENSHOTS === '1') { if (reduceMotion) await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, `assistant-color-${characterColor.slice(1)}.png`), (await win.webContents.capturePage()).toPNG()) }
      }
    }
    check('malformed color payload is rejected', !(await shell.window.webContents.executeJavaScript(`window.hasarbotuAppearance.set(${JSON.stringify({ ...appearance, accentColor: 'url(file:///private)' })})`)))
    for (const reduceMotion of [true, false]) {
      for (const eyeColor of ['#ff0000', '#00ff00', '#0000ff', '#ffffff', '#000000']) {
        const characterColor = eyeColor === '#ffffff' ? '#ffffff' : '#000000'
        check(`native eye color ${eyeColor} accepted`, await shell.window.webContents.executeJavaScript(`window.hasarbotuAppearance.set(${JSON.stringify({ ...appearance, characterColor, eyeColor, reduceMotion })})`))
        const rgb = [1, 3, 5].map(i => parseInt(eyeColor.slice(i, i + 2), 16))
        await until(() => win.webContents.executeJavaScript(`(() => {
          const c = document.querySelector('canvas'), p = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
          let eyes = 0
          for (let y = Math.floor(c.height * .35); y < c.height * .6; y++) for (let x = Math.floor(c.width * .3); x < c.width * .7; x++) {
            const i = (y * c.width + x) * 4
            if (p[i] === ${rgb[0]} && p[i + 1] === ${rgb[1]} && p[i + 2] === ${rgb[2]} && p[i + 3] === 255) eyes++
          }
          return eyes > 10
        })()`), `native selected eyes ${eyeColor}, reduced ${reduceMotion}`)
        check(`native selected eyes ${eyeColor}, reduced ${reduceMotion}`, true)
        if (!reduceMotion && eyeColor === '#ff0000' && process.platform === 'win32') {
          const downward = { x: colorBounds.x + 60, y: colorBounds.y + 360 }
          const isAtTarget = () => {
            const cursor = screen.dipToScreenPoint(screen.getCursorScreenPoint())
            const target = screen.dipToScreenPoint(downward)
            return cursor.x === target.x && cursor.y === target.y
          }
          await positionNativeTestCursor(downward)
          await until(async () => {
            if (!isAtTarget()) {
              await positionNativeTestCursor(downward)
              return false
            }
            const eyesFollowed = await win.webContents.executeJavaScript(`(() => {
            const c=document.querySelector('canvas'), p=c.getContext('2d').getImageData(0,0,c.width,c.height).data
            let eyes=0, top=c.height
            for(let y=0;y<c.height;y++) for(let x=0;x<c.width;x++) { const i=(y*c.width+x)*4; if(p[i]===255&&p[i+1]===0&&p[i+2]===0&&p[i+3]===255){eyes++;top=Math.min(top,y)} }
            return eyes>10 && top>=c.height*.6
            })()`)
            return eyesFollowed && isAtTarget()
          }, 'selected red eyes follow real downward pointer outside the neutral sample region')
          check('selected eyes preserve their exact color while the physical pointer moves them outside the neutral sample region', true)
          await positionNativeTestCursor({ x: colorBounds.x + 60, y: colorBounds.y - 1 })
        }
      }
    }
    } finally {
      // Restoring the user's pointer must not mask a pixel assertion if physical input resumes.
      const restored = await positionNativeTestCursor(colorCursor, { verify: false })
      await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, 'color-pointer-proof.json'), JSON.stringify({ positioned: colorPointer, restored }, null, 2))
    }
    check('character cannot publish appearance', await win.webContents.executeJavaScript('typeof window.hasarbotuAppearance === "undefined"'))
    for (const accentColor of ['#000000', '#ffffff', '#eab308']) {
      await shell.window.webContents.executeJavaScript(`window.hasarbotuAppearance.set(${JSON.stringify({ ...appearance, characterColor: '#b9e7c8', accentColor })})`)
      check(`accent ${accentColor} is a translucent rear halo`, await win.webContents.executeJavaScript(`(() => {
        const c = document.querySelector('canvas'), p = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
        let halo = 0
        for (let i = 0; i < p.length; i += 4) if (p[i + 3] > 15 && p[i + 3] < 200) halo++
        return halo > 100 && p[3] === 0
      })()`))
    }
    const inputs = []
    for (const [name, type] of [['7883c610ed6f5806fb3559725ccc8245.jpg', 'image/jpeg'], ['ChatGPT Görseli 25 Eki 2026 17_34_09.png', 'image/png']]) {
      try { inputs.push(`data:${type};base64,${(await readFile(new URL('../../../../' + name, import.meta.url))).toString('base64')}`) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    const skinChecks = await win.webContents.executeJavaScript(`(${checkSkinRendering.toString()})(${JSON.stringify(inputs)})`)
    check(`native skin pixel checks: ${skinChecks.checks}, formats: ${skinChecks.formats}`, skinChecks.passed)
    await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, 'skin-pixel-proof.json'), JSON.stringify(skinChecks))
    const dressedGestures = await win.webContents.executeJavaScript(`(${sampleGestures.toString()})(true)`)
    check('skin preserves all six taps, drag, wobble, dizzy recovery and idle poses without clipping', dressedGestures.unclipped && dressedGestures.nauseaRecovered && dressedGestures.distinctTapKinds === 6 && dressedGestures.distinctTapDraws === 6, dressedGestures)
    const customImage = await shell.window.webContents.executeJavaScript(`(() => {
      const c = document.createElement('canvas'); c.width = 80; c.height = 40
      const x = c.getContext('2d'); x.fillStyle = '#001c58'; x.fillRect(0, 0, 80, 40)
      x.fillStyle = '#ffec00'; x.fillRect(20, 0, 20, 40)
      return c.toDataURL('image/png')
    })()`)
    await shell.window.webContents.executeJavaScript(`window.hasarbotuAppearance.set(${JSON.stringify({ ...appearance, customImage })})`)
    await until(() => win.webContents.executeJavaScript('document.querySelector("button").dataset.customImage === "true"'))
    check('custom artwork dresses the original body with visible animated eyes', await win.webContents.executeJavaScript(`(() => {
      const c = document.querySelector('canvas'), p = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      let navy = 0, yellow = 0, eyes = 0, body = 0
      for (let i = 0; i < p.length; i += 4) {
        if (p[i] === 0 && p[i + 1] === 28 && p[i + 2] === 88 && p[i + 3] === 255) navy++
        if (p[i] === 255 && p[i + 1] === 236 && p[i + 2] === 0 && p[i + 3] === 255) yellow++
        if (p[i] === 17 && p[i + 1] === 17 && p[i + 2] === 17 && p[i + 3] === 255) eyes++
        if (p[i] === 185 && p[i + 1] === 231 && p[i + 2] === 200 && p[i + 3] === 255) body++
      }
      return navy > 300 && yellow > 100 && eyes > 10 && body > 100 && p[3] === 0
    })()`))
    await shell.window.webContents.executeJavaScript(`window.hasarbotuAppearance.set(${JSON.stringify({ ...appearance, customImage })}); window.hasarbotuAppearance.set(${JSON.stringify(appearance)})`)
    await until(() => win.webContents.executeJavaScript('document.querySelector("button").dataset.customImage === "false"'))
    await win.webContents.executeJavaScript('new Promise(resolve => setTimeout(resolve, 80))')
    check('account/default change cannot be overwritten by a late image decode', await win.webContents.executeJavaScript('document.querySelector("button").dataset.customImage === "false"'))
    if (process.env.HB_CAPTURE_SCREENSHOTS === '1') { await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, 'assistant-custom-appearance.png'), (await win.webContents.capturePage()).toPNG()) }
    await shell.window.webContents.executeJavaScript(`window.hasarbotuAppearance.set(${JSON.stringify({ ...appearance, accentColor: '#635bff', characterColor: '#eff2fa', reduceMotion: false })})`)
    await win.webContents.executeJavaScript(`window.rendererErrors = [];
      window.addEventListener("error", event => window.rendererErrors.push(event.error?.stack || event.message));
      undefined`)
    // Establish actual Windows foreground before inspecting the helper policy.
    shell.window.show(); shell.window.focus()
    await until(() => shell.window.isFocused() && win.isAlwaysOnTop(), 'normal host foreground and assistant topmost band')
    check(`native always-on-top window (actual: ${win.isAlwaysOnTop()})`, win.isAlwaysOnTop())
    check('independent window', !win.getParentWindow())
    check('pointer helper cannot activate Windows foreground', process.platform !== 'win32' || !win.isFocusable())
    if (process.platform === 'win32') {
      assistant.menu.items.find(item => item.label === 'Yardımcıyı klavyeyle taşı').click()
      await until(() => win.isFocusable() && win.isFocused(), 'explicit keyboard movement focus')
      const before = win.getBounds()
      await win.webContents.executeJavaScript('document.querySelector("button").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }))')
      await until(() => win.getBounds().x === before.x - 16, 'keyboard movement reaches native window')
      await win.webContents.executeJavaScript('document.querySelector("button").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))')
      await until(() => !win.isFocusable(), 'Escape returns to nonactivating pointer mode')
      check('explicit keyboard mode preserves native movement and exits on Escape', true)
      assistant.menu.items.find(item => item.label === 'Yardımcıyı klavyeyle taşı').click()
      await until(() => win.isFocused(), 'keyboard mode reentry')
      shell.window.focus()
      await until(() => !win.isFocusable() && shell.window.isFocused(), 'external focus exits keyboard mode')
      check('focus leaving keyboard mode stays with the selected application', true)
    }
    check('fixed 120 DIP character', win.getBounds().width === 120 && win.getBounds().height === 120 && !win.isResizable())
    const surface = await win.webContents.executeJavaScript('({ node: typeof require, process: typeof process, ready: !document.querySelector("button").disabled, keys: Object.keys(window.hasarbotuAssistant) })')
    check('sandbox renderer and bounded preload', surface.node === 'undefined' && surface.process === 'undefined' && surface.ready && surface.keys.sort().join(',') === 'activate,cancel,drag,menu,move,onAppearance,onCatStyle,onDeskInput,onGaze,onMotion,onPaw,onPawCancel,onPlay,playState,press,release')
    await win.webContents.executeJavaScript('window.motionEvents = []; window.motionOff = window.hasarbotuAssistant.onMotion(value => window.motionEvents.push(value)); undefined')
    for (const value of [null, {}, { type: 'drag', x: Infinity }, { type: 'drag', x: 2 }, { type: 'drag', x: '1' }, { type: 'drag', x: 1, dx: Infinity, dy: 0, elapsed: 10 }, { type: 'drag', x: 1, dx: 10, dy: 0, elapsed: -1 }, { type: 'unknown' }]) {
      win.webContents.send('hasarbotu:assistant-motion', value)
    }
    await win.webContents.executeJavaScript('new Promise(resolve => setTimeout(resolve, 80))')
    check('motion preload rejects malformed cosmetic events', await win.webContents.executeJavaScript('window.motionEvents.length === 0'))
    const feedback = ipcMain.listeners('hasarbotu:assistant-success').at(-1)
    feedback({ sender: win.webContents, senderFrame: win.webContents.mainFrame })
    feedback({ sender: shell.window.webContents, senderFrame: { url: shell.window.webContents.getURL() } })
    await win.webContents.executeJavaScript('new Promise(resolve => setTimeout(resolve, 80))')
    check('character and untrusted frames cannot announce saved notes', await win.webContents.executeJavaScript('window.motionEvents.length === 0 && typeof window.hasarbotuAssistantFeedback === "undefined"'))
    const beforeSuccess = await win.webContents.executeJavaScript('window.canvasSignature()')
    await shell.window.webContents.executeJavaScript('window.hasarbotuAssistantFeedback.noteSaved()')
    await until(() => win.webContents.executeJavaScript('window.motionEvents.some(value => value.type === "success")'))
    await until(() => win.webContents.executeJavaScript(`window.canvasSignature() !== ${JSON.stringify(beforeSuccess)}`))
    check('confirmed note feedback reaches the isolated renderer and changes actual character pixels', true)
    await win.webContents.executeJavaScript('window.motionEvents = []')
    const report = ipcMain.listeners('hasarbotu:assistant-feedback').at(-1)
    report({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, { type: 'notification' })
    report({ sender: shell.window.webContents, senderFrame: { url: shell.window.webContents.getURL() } }, { type: 'completed' })
    await win.webContents.executeJavaScript('new Promise(resolve => setTimeout(resolve, 80))')
    check('isolated character and forged frames cannot publish workflow feedback', await win.webContents.executeJavaScript('window.motionEvents.length === 0'))
    await shell.window.webContents.executeJavaScript(`window.hasarbotuAssistantFeedback.activity('first', 'start'); window.hasarbotuAssistantFeedback.activity('second', 'start'); window.hasarbotuAssistantFeedback.activity('first', 'finish')`)
    await until(() => win.webContents.executeJavaScript('window.motionEvents.some(value => value.type === "working" && value.active)'))
    check('overlapping work stays active until the last real operation finishes', await win.webContents.executeJavaScript('window.motionEvents.filter(value => value.type === "working").every(value => value.active)'))
    await shell.window.webContents.executeJavaScript(`window.hasarbotuAssistantFeedback.activity('second', 'fail', 'Belge yüklenemedi. Evrak bölümünden yeniden deneyin.')`)
    await until(() => win.webContents.executeJavaScript('window.motionEvents.some(value => value.type === "error" && value.active) && document.querySelector("button").title.includes("Açıklama")'))
    const showMessage = dialog.showMessageBox
    let errorDialog
    try {
      dialog.showMessageBox = async (_owner, options) => { errorDialog = options; return { response: 0, checkboxChecked: false } }
      await win.webContents.executeJavaScript('window.hasarbotuAssistant.press(); window.hasarbotuAssistant.release()')
      await until(() => Boolean(errorDialog))
      check('clicking a failed operation opens its safe explanation without opening the shortcut panel', errorDialog.detail === 'Belge yüklenemedi. Evrak bölümünden yeniden deneyin.' && !assistant.menuWindow.isVisible())
      errorDialog = undefined
      await shell.window.webContents.executeJavaScript(`window.hasarbotuAssistantFeedback.activity('keyboard', 'start'); window.hasarbotuAssistantFeedback.activity('keyboard', 'fail', 'Görev tamamlanamadı.')`)
      await until(() => win.webContents.executeJavaScript('document.querySelector("button").title.includes("Açıklama")'))
      await win.webContents.executeJavaScript('document.querySelector("button").click()')
      await until(() => Boolean(errorDialog))
      check('keyboard activation opens the same error explanation', errorDialog.detail === 'Görev tamamlanamadı.')
    } finally { dialog.showMessageBox = showMessage }
    await shell.window.webContents.executeJavaScript('window.hasarbotuAssistantFeedback.taskCompleted(); window.hasarbotuAssistantFeedback.notificationReceived()')
    await until(() => win.webContents.executeJavaScript('window.motionEvents.some(value => value.type === "celebrate") && window.motionEvents.some(value => value.type === "notification")'))
    check('confirmed completion and new notification cross the bounded preload', true)
    await new Promise(resolve => setTimeout(resolve, 330))
    if (process.env.HB_CAPTURE_SCREENSHOTS === '1') { await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, 'assistant-success.png'), (await win.webContents.capturePage()).toPNG()) }
    await until(() => win.webContents.executeJavaScript('(()=>{ const c=document.querySelector("canvas"); return c && c.getContext("2d").getImageData(0,0,c.width,c.height).data.some((v,i)=>i%4===3 && v>0) })()'))
    check('upstream Mochi actually renders in sandbox canvas', true)
    const samples = await win.webContents.executeJavaScript('(' + sampleGestures.toString() + ')()')
    check('all interaction, idle and shake phases render without clipping at 2x physical resolution', samples.unclipped)
    check('rapid shaking draws a green face and stars in the actual canvas', samples.nauseaRendered)
    check('shake recovery restores the actual canvas and stops frame work', samples.nauseaRecovered)
    check('six successive clicks select and draw six distinct reactions in the real canvas', samples.distinctTapKinds === 6 && samples.distinctTapDraws === 6)
    check('main renderer keeps privilege-free preload', await shell.window.webContents.executeJavaScript('typeof window.hasarbotuAssistant === "undefined" && Object.keys(window.hasarbotuDesktop).sort().join(",") === "isDesktopShell,platform"'))
    const prefs = win.webContents.getLastWebPreferences()
    check('sandbox isolation and web security', prefs.sandbox && prefs.contextIsolation && prefs.webSecurity && !prefs.nodeIntegration)
    check('helper session isolated from authenticated main app', win.webContents.session !== shell.window.webContents.session)
    shell.window.webContents.setZoomFactor(1.5)
    check('main zoom does not resize helper content', await win.webContents.executeJavaScript('innerWidth === 120'))
    shell.window.webContents.setZoomFactor(1)
    const headers = await fetch(win.webContents.getURL())
    check('assistant HTML available from bridge', headers.status === 200)
    const initial = win.getBounds()
    const command = ipcMain.listeners('hasarbotu:assistant').at(-1)
    command({ sender: shell.window.webContents, senderFrame: shell.window.webContents.mainFrame }, 'left')
    command({ sender: win.webContents, senderFrame: { url: win.webContents.getURL() } }, 'left')
    command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, { action: 'left' })
    check('wrong sender frame and payload rejected', win.getBounds().x === initial.x)
    await win.webContents.executeJavaScript('window.hasarbotuAssistant.move("left")')
    await until(() => win.getBounds().x === initial.x - 16)
    check('renderer keyboard movement reaches native window', true)
    const positionPath = join(app.getPath('userData'), 'assistant-position.json')
    const readPersistedPosition = async (action) => {
      let persisted
      let bounds
      try {
        await until(async () => {
          bounds = win.getBounds()
          try {
            persisted = JSON.parse(await readFile(positionPath, 'utf8'))
            return persisted.x === bounds.x && persisted.y === bounds.y
          } catch (error) { if (error.code === 'ENOENT') return false; throw error }
        }, `debounced position persisted after ${action}`)
      } catch (error) {
        throw new Error(`${error.message}: ${JSON.stringify({ persisted, bounds })}`, { cause: error })
      }
      return persisted
    }
    const saved = await readPersistedPosition('keyboard movement')
    check('actual saved coordinates match window', saved.x === win.getBounds().x && saved.y === win.getBounds().y)
    // Exercise real preload -> IPC -> native movement with a deterministic cursor.
    // Physical mouse acceptance is separate from this integration test.
    const originalCursor = screen.getCursorScreenPoint
    let cursor = { x: saved.x + 60, y: saved.y + 60 }
    const input = async (expectedCommand) => {
      let received = false
      const markReceived = (_event, command) => { if (command === expectedCommand) received = true }
      ipcMain.on('hasarbotu:assistant', markReceived)
      try {
        await win.webContents.executeJavaScript(`window.hasarbotuAssistant.${expectedCommand}()`)
        await until(() => received)
      }
      finally { ipcMain.removeListener('hasarbotu:assistant', markReceived) }
    }
    try {
      screen.getCursorScreenPoint = () => cursor
      await win.webContents.executeJavaScript('window.gazeOff = window.hasarbotuAssistant.onGaze((value) => { window.gaze = value }); undefined')
      await until(() => win.webContents.executeJavaScript('window.gaze?.x === 0 && window.gaze?.y === 0'))
      check('native cursor reaches renderer as relative gaze', true)
      await win.webContents.executeJavaScript('window.gaze = undefined')
      await new Promise((resolve) => setTimeout(resolve, 180))
      check('stationary cursor does not keep sending duplicate gaze IPC', await win.webContents.executeJavaScript('window.gaze === undefined'))
      await win.webContents.executeJavaScript('window.gazeOff(); window.gaze = undefined')
      cursor = { x: cursor.x + 16, y: cursor.y }
      await new Promise((resolve) => setTimeout(resolve, 180))
      check('gaze subscription can be removed', await win.webContents.executeJavaScript('window.gaze === undefined'))
      await win.webContents.executeJavaScript(`window.eyeCenter = (axis = 'x') => {
        const c = document.querySelector('canvas')
        const p = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
        let sum = 0, count = 0
        for (let i = 0; i < p.length; i += 4) {
          if (p[i] < 50 && p[i + 1] < 50 && p[i + 2] < 50 && p[i + 3] > 200) {
            sum += axis === 'y' ? Math.floor((i / 4) / c.width) : (i / 4) % c.width
            count++
          }
        }
        return count ? sum / count / devicePixelRatio : 60
      }; undefined`)
      cursor = { x: saved.x - 800, y: saved.y + 60 }
      await until(() => win.webContents.executeJavaScript('window.eyeCenter() < 55'), 'leftward gaze in canvas')
      cursor = { x: saved.x + 800, y: saved.y + 60 }
      await until(() => win.webContents.executeJavaScript('window.eyeCenter() > 65'), 'rightward gaze in canvas')
      check('cursor movement visibly moves Mochi eyes left and right', true)
      cursor = { x: saved.x + 60, y: saved.y - 800 }
      await until(() => win.webContents.executeJavaScript('window.eyeCenter("y") < 56'), 'upward gaze in canvas')
      if (process.env.HB_CAPTURE_SCREENSHOTS === '1') { await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, 'assistant-gaze-up.png'), (await win.webContents.capturePage()).toPNG()) }
      const upperEyeY = await win.webContents.executeJavaScript('window.eyeCenter("y")')
      cursor = { x: saved.x + 60, y: saved.y + 800 }
      await until(() => win.webContents.executeJavaScript(`window.eyeCenter("y") > ${upperEyeY + 12}`), 'downward gaze in canvas')
      if (process.env.HB_CAPTURE_SCREENSHOTS === '1') { await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, 'assistant-gaze-down.png'), (await win.webContents.capturePage()).toPNG()) }
      check('cursor movement visibly moves Mochi eyes in the correct vertical direction', true)
      cursor = { x: saved.x + 60, y: saved.y + 60 }
      await input('press')
      cursor = { x: cursor.x - 96, y: cursor.y + 32 }
      await input('drag')
      await until(() => win.getBounds().x === saved.x - 96)
      await until(() => win.webContents.executeJavaScript('window.motionEvents.some(value => value.type === "drag" && value.x === -1)'))
      check('native dragging sends bounded direction and relative motion without desktop coordinates', await win.webContents.executeJavaScript('window.motionEvents.filter(value => value.type === "drag").every(value => Object.keys(value).sort().join(",") === "dx,dy,elapsed,type,x")'))
      await new Promise(resolve => setTimeout(resolve, 100))
      if (process.env.HB_CAPTURE_SCREENSHOTS === '1') { await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, 'assistant-drag.png'), (await win.webContents.capturePage()).toPNG()) }
      await input('release')
      await until(() => win.webContents.executeJavaScript('window.motionEvents.some(value => value.type === "release")'))
      check('drag IPC moves native window and saves position', win.getBounds().x === saved.x - 96)
      Object.assign(saved, await readPersistedPosition('drag release'))
      await win.webContents.executeJavaScript('window.motionEvents = []')
      await input('press')
      cursor = { x: cursor.x + 12, y: cursor.y }
      await input('release')
      await until(() => win.webContents.executeJavaScript('window.motionEvents.some(value => value.type === "edge")'))
      check('movement first observed on release sends drag before landing and then edge feedback', await win.webContents.executeJavaScript('window.motionEvents.map(value => value.type).join(",") === "drag,release,edge"'))
      check('native movement publishes unsaturated DIP distances and a monotonic drag age through preload', await win.webContents.executeJavaScript('window.motionEvents.some(value => value.type === "drag" && value.dx === 12 && value.dy === 0 && Number.isFinite(value.elapsed) && value.elapsed >= 0)'))
      Object.assign(saved, await readPersistedPosition('movement first observed on release'))
      await shell.window.webContents.executeJavaScript(`window.hasarbotuAppearance.set(${JSON.stringify({ ...appearance, characterColor: '#eff2fa', reduceMotion: false })})`)
      await input('press')
      for (let step = 0; step < 8; step++) {
        cursor = { x: cursor.x + (step % 2 ? 70 : -70), y: cursor.y }
        await input('drag')
      }
      const hasGreenFace = `(() => {
        const c = document.querySelector('canvas'), p = c.getContext('2d').getImageData(0,0,c.width,c.height).data
        let green = 0
        // The green accent detail is intentionally permanent; sample the face.
        for (let y = Math.floor(c.height * .25); y < c.height * .6; y++) for (let x = Math.floor(c.width * .25); x < c.width * .75; x++) {
          const i = (y * c.width + x) * 4
          if (p[i+3] > 200 && p[i+1] > p[i]+8 && p[i+1] > p[i+2]+8) green++
        }
        return green > 100
      })()`
      await until(() => win.webContents.executeJavaScript(hasGreenFace), 'native shake reaches the actual green face')
      check('native cursor reversals reach IPC, shake detection and visible nausea end to end', true)
      await input('release')
      await shell.window.webContents.executeJavaScript(`window.hasarbotuAppearance.set(${JSON.stringify({ ...appearance, characterColor: '#eff2fa', reduceMotion: true })})`)
      await until(async () => !(await win.webContents.executeJavaScript(hasGreenFace)), 'reduced motion cancels visible nausea')
      check('reduced motion removes actual shake effects during recovery', true)
      await shell.window.webContents.executeJavaScript(`window.hasarbotuAppearance.set(${JSON.stringify({ ...appearance, reduceMotion: false })})`)
      Object.assign(saved, await readPersistedPosition('shake recovery'))
    } finally { screen.getCursorScreenPoint = originalCursor }
    await win.webContents.executeJavaScript(`window.sleepClockDescriptor=Object.getOwnPropertyDescriptor(performance,'now');window.sleepClockBase=performance.now.bind(performance);Object.defineProperty(performance,'now',{configurable:true,value:()=>window.sleepClockBase()+130000});document.querySelector('#assistant').dispatchEvent(new Event('pointerleave'));undefined`)
    await until(() => win.webContents.executeJavaScript(`document.querySelector('#assistant').dataset.sleeping==='true'`),'actual assistant sleep')
    check('sleep indicator is visible, animated and inside the assistant window',await win.webContents.executeJavaScript(`(()=>{const e=document.querySelector('.assistant-sleep'),r=e.getBoundingClientRect();return getComputedStyle(e).display==='flex'&&getComputedStyle(e.firstElementChild).animationName==='assistant-sleep-float'&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})()`))
    win.webContents.send('hasarbotu:assistant-gaze',{x:1,y:1})
    win.webContents.send('hasarbotu:assistant-motion',{type:'notification'})
    await win.webContents.executeJavaScript(`document.querySelector('#assistant').dispatchEvent(new Event('pointerenter'));undefined`)
    await new Promise(resolve=>setTimeout(resolve,800))
    check('sleep survives native gaze, hover and notifications',await win.webContents.executeJavaScript(`document.querySelector('#assistant').dataset.sleeping==='true'`))
    await win.webContents.executeJavaScript(`document.querySelector('#assistant').click();undefined`)
    await until(()=>win.webContents.executeJavaScript(`document.querySelector('#assistant').dataset.sleeping==='false'`),'click wakes sleeping assistant')
    check('click removes the actual sleep indicator',await win.webContents.executeJavaScript(`getComputedStyle(document.querySelector('.assistant-sleep')).display==='none'`))
    await win.webContents.executeJavaScript(`if(window.sleepClockDescriptor)Object.defineProperty(performance,'now',window.sleepClockDescriptor);else delete performance.now;undefined`)
    const ownUrl = win.webContents.getURL()
    await win.webContents.executeJavaScript('location.href = "/dosyalar"')
    await new Promise((resolve) => setTimeout(resolve, 200))
    check('assistant document cannot navigate to app routes', win.webContents.getURL() === ownUrl)
    check('CSP blocks inline scripts', await win.webContents.executeJavaScript('(()=>{const s=document.createElement("script"); s.textContent="window.inlineRan=true";document.head.append(s);return window.inlineRan !== true})()'))
    await win.webContents.executeJavaScript('document.querySelector("button").click()')
    await until(() => assistant.menuWindow.isVisible())
    check('accessible button opens the designed shortcut panel',true)
    await until(() => assistant.menuWindow.webContents.executeJavaScript('!!document.querySelector(".desktop-assistant-panel")'))
    check('menu shares authenticated session with bounded IPC; character stays isolated',await assistant.menuWindow.webContents.executeJavaScript('typeof require === "undefined" && Object.keys(window.hasarbotuAssistantMenu).join(",") === "choose"') && assistant.menuWindow.webContents.session === shell.window.webContents.session && win.webContents.session !== shell.window.webContents.session)
    check('menu cannot overwrite the main settings live preview', await assistant.menuWindow.webContents.executeJavaScript('typeof window.hasarbotuAppearance === "undefined"'))
    check('unauthenticated panel hides case data and has no overflow',await assistant.menuWindow.webContents.executeJavaScript('!document.querySelector("input") && document.body.scrollWidth === innerWidth && document.querySelector("main").scrollHeight <= document.querySelector("main").clientHeight'))
    if (process.env.HB_CAPTURE_SCREENSHOTS === '1') { await writeFile(join(process.env.HB_ASSISTANT_OUTPUT,'assistant-menu.png'),(await assistant.menuWindow.webContents.capturePage()).toPNG()) }
    await assistant.menuWindow.webContents.executeJavaScript('document.querySelector("header button").click()')
    await until(() => !assistant.menuWindow.isVisible())
    check('menu close command hides the actual panel',true)
    await win.webContents.executeJavaScript('window.motionEvents = []')
    await assistant.menuWindow.webContents.executeJavaScript('window.hasarbotuAssistantFeedback.noteSaved()')
    await until(() => win.webContents.executeJavaScript('window.motionEvents.some(value => value.type === "success")'))
    check('standalone quick-note panel also reaches cosmetic feedback', true)
    await win.webContents.executeJavaScript('document.querySelector("button").dispatchEvent(new Event("pointerenter"))')
    await new Promise(resolve => setTimeout(resolve, 1050))
    if (process.env.HB_CAPTURE_SCREENSHOTS === '1') { await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, 'assistant-curious.png'), (await win.webContents.capturePage()).toPNG()) }
    await win.webContents.executeJavaScript('document.querySelector("button").dispatchEvent(new Event("pointerleave")); window.motionOff(); undefined')
    shell.window.minimize()
    await until(() => shell.window.isMinimized())
    check('helper survives main minimize', win.isVisible() && win.isAlwaysOnTop())
    await win.webContents.executeJavaScript('window.hasarbotuAssistant.menu()')
    await until(() => assistant.menuWindow.isVisible())
    assistant.menu.items.find((item) => item.label === 'Dosyalar').click()
    check('case shortcut keeps the main window minimized', shell.window.isMinimized() && assistant.menuWindow.isVisible())
    await assistant.menuWindow.webContents.executeJavaScript('[...document.querySelectorAll("button")].find(button => button.textContent === "Giriş yap").click()')
    await until(() => !shell.window.isMinimized())
    check('explicit login shortcut restores main window', true)
    assistant.menu.items.find((item) => item.label === 'Yardımcıyı gizle').click()
    check('hide action hides native helper', !win.isVisible())
    assistant.menu.items.find((item) => item.label === 'Yardımcıyı göster').click()
    check('show action recovers native helper above other windows', win.isVisible() && win.isAlwaysOnTop())
    win.close()
    check('closing the helper hides it without losing recovery', !win.isDestroyed() && !win.isVisible())
    assistant.show()
    for (const theme of ['light', 'dark']) {
      nativeTheme.themeSource = theme
      await until(() => win.webContents.executeJavaScript(`matchMedia('(prefers-color-scheme: dark)').matches === ${theme === 'dark'}`))
      check(`theme ${theme} has no overflow`, await win.webContents.executeJavaScript('document.body.scrollWidth === innerWidth && document.body.scrollHeight === innerHeight'))
      if (process.env.HB_CAPTURE_SCREENSHOTS === '1') { await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, `assistant-${theme}.png`), (await win.webContents.capturePage()).toPNG()) }
    }
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await until(() => win.webContents.executeJavaScript('matchMedia("(prefers-reduced-motion: reduce)").matches'))
    // The media-query change event applies the neutral pose at the next render.
    await win.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
    const still = await win.webContents.executeJavaScript('window.canvasSignature()')
    await new Promise((resolve) => setTimeout(resolve, 300))
    check('reduced motion renders a still visible character', await win.webContents.executeJavaScript(`window.canvasSignature() === ${JSON.stringify(still)}`))
    // Use a real Chromium scale change: CDP's synthetic DPR does not notify
    // physical-pixel ResizeObservers, unlike zoom or moving between monitors.
    const originalRatio = await win.webContents.executeJavaScript('devicePixelRatio')
    win.webContents.setZoomFactor(2)
    await until(() => win.webContents.executeJavaScript(`devicePixelRatio === ${originalRatio * 2} && document.querySelector("canvas").width === Math.round(120 * devicePixelRatio)`), 'scaled canvas resolution')
    check('real Chromium scaling rebuilds the still canvas at native resolution', true)
    win.webContents.setZoomFactor(1)
    await until(() => win.webContents.executeJavaScript(`devicePixelRatio === ${originalRatio} && document.querySelector("canvas").width === Math.round(120 * devicePixelRatio)`))
    await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
    await until(() => win.webContents.executeJavaScript('!matchMedia("(prefers-reduced-motion: reduce)").matches'))
    const readCursor = screen.getCursorScreenPoint
    let hiddenCursorReads = 0
    try {
      screen.getCursorScreenPoint = () => { hiddenCursorReads++; return readCursor() }
      win.hide()
      await until(() => win.webContents.executeJavaScript('document.hidden'))
      const hiddenCanvas = await win.webContents.executeJavaScript('window.canvasSignature()')
      await new Promise((resolve) => setTimeout(resolve, 300))
      check('hidden helper stops cursor polling', hiddenCursorReads === 0)
      check('hidden helper stops drawing', await win.webContents.executeJavaScript(`window.canvasSignature() === ${JSON.stringify(hiddenCanvas)}`))
      assistant.show()
      await until(() => hiddenCursorReads > 0)
      check('showing helper restarts gaze', true)
    } finally { screen.getCursorScreenPoint = readCursor }
    await checkCatDesk(shell, win, assistant.menuWindow)
    await checkCatPreferences(shell, assistant)
    const rendererErrors = await win.webContents.executeJavaScript('window.rendererErrors')
    check(rendererErrors.length ? `renderer interaction reported uncaught errors: ${rendererErrors.join('\n')}`
      : 'renderer interaction has no uncaught errors', rendererErrors.length === 0)
    win.webContents.debugger.detach()
    // A final movement followed immediately by disposal must survive recreation.
    command({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, 'left')
    Object.assign(saved, { x: win.getBounds().x, y: win.getBounds().y })
    await assistant.dispose()
    check('dispose removes IPC listeners', ipcMain.listenerCount('hasarbotu:assistant') === 0)
    check('dispose removes success feedback listener', ipcMain.listenerCount('hasarbotu:assistant-success') === 0)
    check('dispose removes workflow feedback listener', ipcMain.listenerCount('hasarbotu:assistant-feedback') === 0)
    check('dispose removes shortcut panel and its IPC',assistant.menuWindow.isDestroyed() && ipcMain.listenerCount('hasarbotu:assistant-menu') === 0)
    assistant = await startDesktopAssistant(options)
    check('recreation restores persisted position', assistant.window.getBounds().x === saved.x && assistant.window.getBounds().y === saved.y)
    screen.emit('display-metrics-changed', {}, getTestDisplay(), ['workArea'])
    check('display update keeps visible position', assistant.window.getBounds().x === saved.x)
    shell.window.destroy()
    check('main close destroys helper and IPC', assistant.window.isDestroyed() && ipcMain.listenerCount('hasarbotu:assistant') === 0)
  } catch (error) {
    checks.push({ name: error instanceof Error ? error.message : 'unexpected failure', pass: false })
    if (assistant && !assistant.window.isDestroyed()) {
      const pixels = await assistant.window.webContents.executeJavaScript(`(() => {
        const c = document.querySelector('canvas'), p = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
        const red = []
        for (let y=0;y<c.height;y++) for(let x=0;x<c.width;x++) { const i=(y*c.width+x)*4; if(p[i]===255&&p[i+1]===0&&p[i+2]===0&&p[i+3]===255) red.push([x,y]) }
        return { width:c.width,height:c.height,hidden:document.hidden,state:{...document.querySelector('button').dataset},redPixels:red.length,redBounds:red.length?{left:Math.min(...red.map(p=>p[0])),top:Math.min(...red.map(p=>p[1])),right:Math.max(...red.map(p=>p[0])),bottom:Math.max(...red.map(p=>p[1]))}:null }
      })()`)
      await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, 'assistant-failure.json'), JSON.stringify({ error: error.message, bounds: assistant.window.getBounds(), cursor: screen.getCursorScreenPoint(), pixels }, null, 2))
    }
  } finally {
    await assistant?.dispose()
    await shell?.close()
    await writeFile(process.env.HB_ASSISTANT_RESULT, JSON.stringify(checks, null, 2))
    await writeFile(join(process.env.HB_ASSISTANT_OUTPUT, 'assistant-checks.json'), JSON.stringify(checks, null, 2))
    app.exit(checks.every((item) => item.pass) ? 0 : 1)
  }
})
