import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'

function keyboardFixture() {
  const listeners = new Map<string, (event?: Record<string, unknown>) => void>()
  const send = vi.fn()
  class Element {}
  runInNewContext(readFileSync(new URL('../dist/preload/preload.cjs', import.meta.url), 'utf8'), {
    exports: {}, process: { platform: 'win32' },
    window: { addEventListener: (name: string, listener: (event?: Record<string, unknown>) => void) => listeners.set(name, listener) },
    Element,
    require: () => ({ ipcRenderer: { send }, contextBridge: { exposeInMainWorld: vi.fn() } }),
  })
  const input = (type: string, code: string, key: string, extras = {}) => listeners.get(type)?.({
    isTrusted: true, type, code, key, composedPath: () => [], getModifierState: () => false, ...extras,
  })
  return { input, send, blur: () => listeners.get('blur')?.(), Element }
}

it('forwards localized keys and chords in the app and clears badges on blur', () => {
  const { input, send, blur } = keyboardFixture()
  input('keydown', 'KeyS', 's', { ctrlKey: true, shiftKey: true })
  input('keyup', 'KeyS', 's')
  input('keydown', 'KeyO', 'ş')
  input('keyup', 'KeyO', 'ş')
  input('keydown', 'Numpad9', '9')
  input('keydown', 'KeyQ', '@', { ctrlKey: true, altKey: true, getModifierState: () => true })
  input('keyup', 'KeyQ', '@')
  input('keydown', 'F24', 'F24')
  blur()
  expect(send.mock.calls).toEqual([
    ['hasarbotu:assistant-key', 31, 'Ctrl+Shift+S'], ['hasarbotu:assistant-key', -31],
    ['hasarbotu:assistant-key', 24, 'Ş'], ['hasarbotu:assistant-key', -24],
    ['hasarbotu:assistant-key', 100, 'Num 9'],
    ['hasarbotu:assistant-key', 16, 'AltGr+@'], ['hasarbotu:assistant-key', -16],
    ['hasarbotu:assistant-key', 126, 'F24'], ['hasarbotu:assistant-key', 0],
  ])
})

it('labels the function row, numeric keypad, national layouts and navigation keys', () => {
  const { input, send } = keyboardFixture()
  const matrix = [
    ...Array.from({ length: 24 }, (_, index) => ['F' + (index + 1), 'F' + (index + 1), 'F' + (index + 1)]),
    ...Array.from({ length: 10 }, (_, index) => ['Numpad' + index, String(index), 'Num ' + index]),
    ['NumpadAdd', '+', 'Num +'], ['NumpadEnter', 'Enter', 'Num ↵'], ['NumpadDecimal', ',', 'Num ,'],
    ['KeyQ', 'q', 'Q'], ['KeyQ', 'f', 'F'], ['KeyW', 'ğ', 'Ğ'], ['BracketLeft', 'ü', 'Ü'], ['KeyO', 'ş', 'Ş'],
    ['ArrowUp', 'ArrowUp', '↑'], ['ArrowDown', 'ArrowDown', '↓'], ['ArrowLeft', 'ArrowLeft', '←'],
    ['ArrowRight', 'ArrowRight', '→'], ['PageUp', 'PageUp', 'PgUp'], ['PageDown', 'PageDown', 'PgDn'],
    ['Backspace', 'Backspace', '⌫'], ['Escape', 'Escape', 'Esc'], ['PrintScreen', 'PrintScreen', 'PrtSc'],
  ]
  for (const [code, key] of matrix) input('keydown', code, key)
  expect(send.mock.calls.map(([, , label]) => label)).toEqual(matrix.map(([, , label]) => label))
})

it('ignores repeated, synthetic, composition and sensitive-field presses', () => {
  const { input, send, Element } = keyboardFixture()
  const sensitive = Object.assign(new Element(), { closest: () => sensitive })
  input('keydown', 'KeyA', 'a', { repeat: true })
  input('keydown', 'KeyA', 'a', { isTrusted: false })
  input('keydown', 'KeyA', 'a', { isComposing: true })
  input('keydown', 'KeyA', 'a', { composedPath: () => [sensitive] })
  expect(send).not.toHaveBeenCalled()
})

it('gives navigation, function, modifier and keypad keys distinct physical positions and releases', () => {
  const { input, send } = keyboardFixture()
  const keys = [
    ['KeyA', 'a'], ['KeyS', 's'], ['ArrowLeft', 'ArrowLeft'], ['ArrowRight', 'ArrowRight'],
    ['F1', 'F1'], ['F2', 'F2'], ['ControlLeft', 'Control'], ['ControlRight', 'Control'],
    ['Digit9', '9'], ['Numpad9', '9'], ['NumpadEnter', 'Enter'], ['Space', ' '],
  ]
  for (const [code, key] of keys) {
    input('keydown', code, key)
    input('keyup', code, key)
  }
  const slots = send.mock.calls.filter(([, slot]) => slot > 0).map(([, slot]) => slot)
  expect(new Set(slots).size).toBe(keys.length)
  expect(slots).not.toContain(60)
  expect(send.mock.calls.filter(([, slot]) => slot < 0).map(([, slot]) => -slot)).toEqual(slots)
})

it('exposes only exact left and right paw payloads to the assistant renderer', () => {
  const ipcRenderer = new EventEmitter()
  const exposeInMainWorld = vi.fn()
  runInNewContext(readFileSync(new URL('../dist/preload/assistant-preload.cjs', import.meta.url), 'utf8'), {
    exports: {},
    require: () => ({ ipcRenderer, contextBridge: { exposeInMainWorld } }),
  })
  const api = exposeInMainWorld.mock.calls[0][1]
  const receive = vi.fn()
  const unsubscribe = api.onPaw(receive)
  const signal = (value: unknown) => ipcRenderer.emit('hasarbotu:assistant-paw', {}, value)
  for (const invalid of [null, undefined, true, 65, 'Left', 'right\n', 'cancel', ['left'], { side: 'left', key: 'a' }]) signal(invalid)
  signal('left')
  signal('right')
  unsubscribe()
  signal('left')
  expect(receive.mock.calls).toEqual([['left'], ['right']])
})

it('accepts only bounded chords and all five mouse button flags', () => {
  const ipcRenderer = new EventEmitter()
  const exposeInMainWorld = vi.fn()
  runInNewContext(readFileSync(new URL('../dist/preload/assistant-preload.cjs', import.meta.url), 'utf8'), {
    exports: {}, require: () => ({ ipcRenderer, contextBridge: { exposeInMainWorld } }),
  })
  const receive = vi.fn()
  const off = exposeInMainWorld.mock.calls[0][1].onDeskInput(receive)
  ipcRenderer.emit('hasarbotu:assistant-key', {}, 31, 'Ctrl+Shift+S')
  ipcRenderer.emit('hasarbotu:assistant-key', {}, 100, 'Num 9')
  ipcRenderer.emit('hasarbotu:assistant-key', {}, -100)
  ipcRenderer.emit('hasarbotu:assistant-key', {}, 127, 'out')
  ipcRenderer.emit('hasarbotu:assistant-key', {}, 58, 'reserved')
  ipcRenderer.emit('hasarbotu:assistant-key', {}, 31, 'one\ntwo')
  ipcRenderer.emit('hasarbotu:assistant-key', {}, 31, 'a'.repeat(33))
  ipcRenderer.emit('hasarbotu:assistant-mouse', {}, 31)
  ipcRenderer.emit('hasarbotu:assistant-mouse', {}, 32)
  off()
  ipcRenderer.emit('hasarbotu:assistant-mouse', {}, 4)
  expect(receive.mock.calls).toEqual([['key', 31, 'Ctrl+Shift+S'], ['key', 100, 'Num 9'], ['key', -100], ['mouse', 31]])
})
