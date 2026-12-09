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

export function catKeyEvent(code: string, key: string, modifiers: number, down: boolean) {
  const slot = catKeys.get(code)
  if (!down) return slot === undefined ? undefined : { slot: -slot }

  const name = Object.hasOwn(keyLabels, key) ? keyLabels[key]
    : /^F(?:[1-9]|1\d|2[0-4])$/.test(key) ? key
      : /^[\p{L}\p{N}\p{P}\p{S}]$/u.test(key) ? key : undefined
  if (!name) return slot === undefined ? undefined : { slot, label: '⌨' }
  const altGraph = Boolean(modifiers & 16)
  const labels = [
    (modifiers & 8) && key !== 'Meta' && 'Win',
    (modifiers & 2) && !altGraph && key !== 'Control' && 'Ctrl',
    altGraph && key !== 'AltGraph' && 'AltGr',
    (modifiers & 4) && !altGraph && key !== 'Alt' && 'Alt',
    (modifiers & 1) && key !== 'Shift' && 'Shift',
  ].filter(Boolean)
  return { slot: slot ?? 60, label: [...labels, code.startsWith('Numpad') ? 'Num ' + name : name].join('+') }
}
