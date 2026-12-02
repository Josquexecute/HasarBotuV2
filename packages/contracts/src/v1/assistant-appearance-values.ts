/** Presentation defaults stay independent of runtime schema and insurance rules. */
export const ASSISTANT_CHARACTERS = ['touch', 'cat'] as const
export const ASSISTANT_CAT_COATS = ['tuxedo', 'orange-tabby', 'brown-tabby', 'calico', 'white', 'blue-gray'] as const
export const DEFAULT_ASSISTANT_CAT_COAT = ASSISTANT_CAT_COATS[0]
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
