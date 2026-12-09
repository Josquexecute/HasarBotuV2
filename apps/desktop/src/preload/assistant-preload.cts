import { contextBridge, ipcRenderer } from 'electron'

// Only the dedicated assistant window receives this surface. No channel name,
// URL, path, cursor coordinates or general Electron API comes from the renderer.
contextBridge.exposeInMainWorld('hasarbotuAssistant', Object.freeze({
  playState: (value: unknown) => ipcRenderer.send('hasarbotu:touch-state', value),
  onPlay: (callback: unknown) => {
    if (typeof callback !== 'function') throw new TypeError('Touch callback must be a function')
    const listener = (_event: Electron.IpcRendererEvent, value: unknown) => {
      if (!value || typeof value !== 'object') return
      const data = value as Record<string, unknown>
      if (data.type === 'play' && typeof data.id === 'string' && /^[a-z][a-z0-9-]{0,47}$/.test(data.id)) callback({ type: 'play', id: data.id })
      else if (typeof data.type === 'string' && ['calm', 'stop', 'pause', 'resume', 'sleep', 'wake'].includes(data.type)) callback({ type: data.type })
    }
    ipcRenderer.on('hasarbotu:touch-control', listener)
    return () => ipcRenderer.removeListener('hasarbotu:touch-control', listener)
  },
  press: () => ipcRenderer.send('hasarbotu:assistant', 'press'),
  drag: () => ipcRenderer.send('hasarbotu:assistant', 'drag'),
  release: () => ipcRenderer.send('hasarbotu:assistant', 'release'),
  cancel: () => ipcRenderer.send('hasarbotu:assistant', 'cancel'),
  menu: () => ipcRenderer.send('hasarbotu:assistant', 'menu'),
  activate: () => ipcRenderer.send('hasarbotu:assistant', 'activate'),
  move: (direction: unknown) => {
    if (direction === 'left' || direction === 'right' || direction === 'up' || direction === 'down') {
      ipcRenderer.send('hasarbotu:assistant', direction)
    }
  },
  onPaw: (callback: unknown) => {
    if (typeof callback !== 'function') throw new TypeError('Paw callback must be a function')
    const listener = (_event: Electron.IpcRendererEvent, value: unknown) => {
      if (value === 'left' || value === 'right') callback(value)
    }
    ipcRenderer.on('hasarbotu:assistant-paw', listener)
    return () => ipcRenderer.removeListener('hasarbotu:assistant-paw', listener)
  },
  onPawCancel: (callback: unknown) => {
    if (typeof callback !== 'function') throw new TypeError('Paw cancellation callback must be a function')
    const listener = () => callback()
    ipcRenderer.on('hasarbotu:assistant-paw-cancel', listener)
    return () => ipcRenderer.removeListener('hasarbotu:assistant-paw-cancel', listener)
  },
  onDeskInput: (callback: unknown) => {
    if (typeof callback !== 'function') throw new TypeError('Desk callback must be a function')
    const key = (_event: Electron.IpcRendererEvent, slot: unknown, label: unknown) => {
      if (typeof slot !== 'number' || !Number.isInteger(slot) || Math.abs(slot) > 126 || [58, 59].includes(Math.abs(slot)) || slot === -60) return
      if (slot <= 0) callback('key', slot)
      else if (typeof label === 'string' && /^[\p{L}\p{N}\p{P}\p{S}][\p{L}\p{N}\p{P}\p{S} ]{0,31}$/u.test(label)) callback('key', slot, label)
    }
    const mouse = (_event: Electron.IpcRendererEvent, buttons: unknown) => {
      if (typeof buttons === 'number' && Number.isInteger(buttons) && buttons >= 0 && buttons <= 31) callback('mouse', buttons)
    }
    const wheel = (_event: Electron.IpcRendererEvent, direction: unknown) => {
      if (direction === -1 || direction === 1) callback('wheel', direction)
    }
    ipcRenderer.on('hasarbotu:assistant-key', key)
    ipcRenderer.on('hasarbotu:assistant-mouse', mouse)
    ipcRenderer.on('hasarbotu:assistant-wheel', wheel)
    return () => {
      ipcRenderer.removeListener('hasarbotu:assistant-key', key)
      ipcRenderer.removeListener('hasarbotu:assistant-mouse', mouse)
      ipcRenderer.removeListener('hasarbotu:assistant-wheel', wheel)
    }
  },
  onGaze: (callback: unknown) => {
    if (typeof callback !== 'function') throw new TypeError('Gaze callback must be a function')
    const listener = (_event: Electron.IpcRendererEvent, value: unknown) => {
      if (typeof value !== 'object' || value === null) return
      const { x, y, moved, dx, dy, near } = value as Record<string, unknown>
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)
        || Math.abs(x) > 1 || Math.abs(y) > 1) return
      callback(typeof moved === 'boolean' ? {
        x, y, moved,
        dx: typeof dx === 'number' && Number.isFinite(dx) && Math.abs(dx) <= 1 ? dx : 0,
        dy: typeof dy === 'number' && Number.isFinite(dy) && Math.abs(dy) <= 1 ? dy : 0,
        near: typeof near === 'number' && near >= 0 && near <= 1 ? near : 0,
      } : { x, y })
    }
    ipcRenderer.on('hasarbotu:assistant-gaze', listener)
    return () => ipcRenderer.removeListener('hasarbotu:assistant-gaze', listener)
  },
  onCatStyle: (callback: unknown) => {
    if (typeof callback !== 'function') throw new TypeError('Cat style callback must be a function')
    // This channel is sent only by the main process using validated desktop settings.
    const listener = (_event: Electron.IpcRendererEvent, value: unknown) => callback(value)
    ipcRenderer.on('hasarbotu:desktop-cat-style', listener)
    return () => ipcRenderer.removeListener('hasarbotu:desktop-cat-style', listener)
  },
  onAppearance: (callback: unknown) => {
    if (typeof callback !== 'function') throw new TypeError('Appearance callback must be a function')
    const listener = (_event: Electron.IpcRendererEvent, value: unknown) => {
      if (typeof value !== 'object' || value === null) return
      const data = value as Record<string, unknown>
      if (typeof data.accentColor !== 'string' || !/^#[a-f0-9]{6}$/i.test(data.accentColor)
        || typeof data.characterColor !== 'string' || !/^#[a-f0-9]{6}$/i.test(data.characterColor)
        || typeof data.reduceMotion !== 'boolean') return
      if (data.customImage != null && (typeof data.customImage !== 'string' || data.customImage.length > 360_000
        || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(data.customImage))) return
      if (data.eyeColor != null && (typeof data.eyeColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(data.eyeColor))) return
      const { character, catCoat } = data
      if (character !== undefined && character !== 'touch' && character !== 'cat') return
      if (catCoat !== undefined && (typeof catCoat !== 'string' || !/^(tuxedo|orange-tabby|brown-tabby|calico|white|blue-gray)$/.test(catCoat))) return
      callback({ accentColor: data.accentColor, characterColor: data.characterColor, eyeColor: data.eyeColor, reduceMotion: data.reduceMotion, customImage: data.customImage, character, catCoat })
    }
    ipcRenderer.on('hasarbotu:assistant-appearance', listener)
    return () => ipcRenderer.removeListener('hasarbotu:assistant-appearance', listener)
  },
  onMotion: (callback: unknown) => {
    if (typeof callback !== 'function') throw new TypeError('Motion callback must be a function')
    const listener = (_event: Electron.IpcRendererEvent, value: unknown) => {
      if (typeof value !== 'object' || value === null) return
      const { type, x } = value as Record<string, unknown>
      if (type === 'release' || type === 'success' || type === 'notification' || type === 'celebrate' || type === 'activity') callback({ type })
      else if ((type === 'working' || type === 'error') && typeof (value as Record<string, unknown>).active === 'boolean') callback({ type, active: (value as Record<string, unknown>).active })
      else if ((type === 'drag' || type === 'edge') && typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= 1) {
        if (type === 'edge') { callback({ type, x }); return }
        const { dx, dy, elapsed } = value as Record<string, unknown>
        if (typeof dx !== 'number' || !Number.isFinite(dx) || typeof dy !== 'number' || !Number.isFinite(dy)
          || typeof elapsed !== 'number' || !Number.isFinite(elapsed) || elapsed < 0) return
        callback({ type, x, dx, dy, elapsed })
      }
    }
    ipcRenderer.on('hasarbotu:assistant-motion', listener)
    return () => ipcRenderer.removeListener('hasarbotu:assistant-motion', listener)
  },
}))
