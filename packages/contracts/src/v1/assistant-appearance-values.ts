/** Presentation defaults stay independent of runtime schema and insurance rules. */
export const ASSISTANT_CHARACTERS = ['touch', 'cat'] as const
export const ASSISTANT_CAT_COATS = ['tuxedo', 'orange-tabby', 'brown-tabby', 'calico', 'white', 'blue-gray'] as const
export const DEFAULT_ASSISTANT_CAT_COAT = ASSISTANT_CAT_COATS[0]
export const DESKTOP_CAT_COATS = [...ASSISTANT_CAT_COATS, 'siamese', 'flame-point', 'black', 'gray-white',
  'orange-white', 'tortoiseshell', 'torbie', 'cream', 'silver'] as const
export const DESKTOP_CAT_COAT_LABELS: Record<typeof DESKTOP_CAT_COATS[number], string> = {
  tuxedo: 'Siyah-beyaz smokin', 'orange-tabby': 'Turuncu tekir', 'brown-tabby': 'Kahverengi tekir',
  calico: 'Üç renkli', white: 'Beyaz', 'blue-gray': 'Mavi-gri', siamese: 'Siyam',
  'flame-point': 'Kızıl uçlu Siyam', black: 'Siyah', 'gray-white': 'Gri-beyaz',
  'orange-white': 'Turuncu-beyaz', tortoiseshell: 'Kaplumbağa kabuğu', torbie: 'Alacalı tekir',
  cream: 'Krem', silver: 'Gümüş tekir',
}

export interface DesktopCatColors {
  fur: string
  eyes: string
  keyboard: string
  mouse: string
}

export interface DesktopCatSettings {
  coat: typeof DESKTOP_CAT_COATS[number] | null
  palette: string | null
  palettes: { name: string; colors: DesktopCatColors }[]
  mini: boolean
  opacity: number
  greenScreen: boolean
  hideFromCapture: boolean
}

export const DEFAULT_DESKTOP_CAT_SETTINGS: DesktopCatSettings = {
  coat: null, palette: null, palettes: [], mini: false, opacity: 100, greenScreen: false, hideFromCapture: false,
}
export const ASSISTANT_CHARACTER_HEADER = 'x-hb-assistant'

export interface AssistantAppearance {
  /** Missing fields retain the Touch and black-and-white defaults for old records. */
  character?: typeof ASSISTANT_CHARACTERS[number] | undefined
  catCoat?: typeof ASSISTANT_CAT_COATS[number] | undefined
  scheme: 'system' | 'light' | 'dark'
  accentColor: string
  characterColor: string
  /** Missing/null keeps automatic contrast for preferences saved by older clients. */
  eyeColor?: string | null | undefined
  textSize: 'normal' | 'large'
  reduceMotion: boolean
  /** Sanitized, bounded PNG; absent on preferences created before custom characters. */
  customImage?: string | null | undefined
}
export const DEFAULT_ASSISTANT_APPEARANCE: AssistantAppearance = {
  scheme: 'system', accentColor: '#635bff', characterColor: '#eff2fa', textSize: 'normal', reduceMotion: false,
}
