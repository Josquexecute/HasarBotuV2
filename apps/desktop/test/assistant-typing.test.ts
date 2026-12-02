import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'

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
