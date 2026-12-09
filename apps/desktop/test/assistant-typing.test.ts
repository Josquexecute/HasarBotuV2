import { catKeyEvent } from '../src/main/assistant-keys.js'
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
    Element, document: { activeElement: null },
    require: () => ({ ipcRenderer: { send }, contextBridge: { exposeInMainWorld: vi.fn() } }),
  })
  const input = (type: string, code: string, key: string, extras = {}) => listeners.get(type)?.({
    isTrusted: true, type, code, key, composedPath: () => [], getModifierState: () => false, ...extras,
  })
  return { input, send, Element }
}

it('forwards localized keys and repeats inside the app without a key-up label', () => {
  const { input, send } = keyboardFixture()
  input('keydown', 'KeyS', 'S', { ctrlKey: true, shiftKey: true })
  input('keydown', 'KeyS', 'S', { ctrlKey: true, shiftKey: true, repeat: true })
  input('keyup', 'KeyS', 'S')
  expect(send.mock.calls).toEqual([
    ['hasarbotu:assistant-key', 'keydown', 'KeyS', 'S', 3],
    ['hasarbotu:assistant-key', 'keydown', 'KeyS', 'S', 3],
    ['hasarbotu:assistant-key', 'keyup', 'KeyS', '', 0],
  ])
  expect(catKeyEvent('KeyS', 'S', 3, true)).toEqual({ slot: 31, label: 'Ctrl+Shift+S' })
  expect(catKeyEvent('KeyQ', '@', 22, true)).toEqual({ slot: 16, label: 'AltGr+@' })
})

it('labels the function row, numeric keypad, national layouts and navigation keys', () => {
  const matrix = [
    ...Array.from({ length: 24 }, (_, index) => ['F' + (index + 1), 'F' + (index + 1), 'F' + (index + 1)]),
    ...Array.from({ length: 10 }, (_, index) => ['Numpad' + index, String(index), 'Num ' + index]),
    ['NumpadAdd', '+', 'Num +'], ['NumpadEnter', 'Enter', 'Num ↵'], ['NumpadDecimal', ',', 'Num ,'],
    ['KeyQ', 'q', 'q'], ['KeyQ', 'f', 'f'], ['KeyI', 'ı', 'ı'], ['Quote', 'i', 'i'], ['KeyW', 'ğ', 'ğ'],
    ['BracketLeft', 'ü', 'ü'], ['KeyO', 'ş', 'ş'], ['KeyB', 'İ', 'İ'],
    ['ArrowUp', 'ArrowUp', '↑'], ['ArrowDown', 'ArrowDown', '↓'], ['ArrowLeft', 'ArrowLeft', '←'],
    ['ArrowRight', 'ArrowRight', '→'], ['PageUp', 'PageUp', 'PgUp'], ['PageDown', 'PageDown', 'PgDn'],
    ['Backspace', 'Backspace', '⌫'], ['Escape', 'Escape', 'Esc'], ['PrintScreen', 'PrintScreen', 'PrtSc'],
  ]
  for (const [code, key, label] of matrix) expect(catKeyEvent(code!, key!, 0, true)?.label).toBe(label)
})

it('ignores synthetic, composition and sensitive-field presses', () => {
  const { input, send, Element } = keyboardFixture()
  const sensitive = Object.assign(new Element(), { matches: () => true })
  input('keydown', 'KeyA', 'a', { isTrusted: false })
  input('keydown', 'KeyA', 'a', { isComposing: true })
  input('keydown', 'KeyA', 'a', { composedPath: () => [sensitive] })
  expect(send).not.toHaveBeenCalled()
})

it('gives navigation, function, modifier and keypad keys distinct physical positions and releases', () => {
  const keys = [
    ['KeyA', 'a'], ['KeyS', 's'], ['ArrowLeft', 'ArrowLeft'], ['ArrowRight', 'ArrowRight'],
    ['F1', 'F1'], ['F2', 'F2'], ['ControlLeft', 'Control'], ['ControlRight', 'Control'],
    ['Digit9', '9'], ['Numpad9', '9'], ['NumpadEnter', 'Enter'], ['Space', ' '],
  ]
  const slots = keys.map(([code, key]) => catKeyEvent(code!, key!, 0, true)!.slot)
  expect(new Set(slots).size).toBe(keys.length)
  expect(slots).not.toContain(60)
  expect(keys.map(([code]) => -catKeyEvent(code!, '', 0, false)!.slot)).toEqual(slots)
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
