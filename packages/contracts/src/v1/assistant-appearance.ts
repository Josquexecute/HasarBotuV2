import { z } from 'zod'
import { idSchema } from '../common/primitives.js'
import { ASSISTANT_CHARACTERS, ASSISTANT_CAT_COATS, DESKTOP_CAT_COATS, type DesktopCatSettings } from './assistant-appearance-values.js'

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const catPaletteName = z.string().trim().min(1).max(32).regex(/^[^\p{Cc}]+$/u)
export const desktopCatSettingsSchema = z.strictObject({
  coat: z.enum(DESKTOP_CAT_COATS).nullable(),
  palette: catPaletteName.nullable(),
  palettes: z.array(z.strictObject({
    name: catPaletteName,
    colors: z.strictObject({ fur: color, eyes: color, keyboard: color, mouse: color }),
  })).max(16),
  mini: z.boolean(),
  opacity: z.number().int().min(25).max(100),
  greenScreen: z.boolean(),
  hideFromCapture: z.boolean().default(false),
}).refine(({ palette, palettes }) => new Set(palettes.map(item => item.name)).size === palettes.length
  && (palette === null || palettes.some(item => item.name === palette))) satisfies z.ZodType<DesktopCatSettings>
export { DEFAULT_DESKTOP_CAT_SETTINGS } from './assistant-appearance-values.js'
export const assistantAppearanceSchema = z.strictObject({
  scheme: z.enum(['system', 'light', 'dark']), accentColor: color, characterColor: color,
  character: z.enum(ASSISTANT_CHARACTERS).optional(), catCoat: z.enum(ASSISTANT_CAT_COATS).optional(),
  eyeColor: color.nullable().optional(),
  textSize: z.enum(['normal', 'large']), reduceMotion: z.boolean(),
  customImage: z.string().max(360_000).regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/).nullable().optional(),
})
export { ASSISTANT_CHARACTER_HEADER, DEFAULT_ASSISTANT_APPEARANCE, type AssistantAppearance } from './assistant-appearance-values.js'
export const assistantAppearanceResponseSchema = z.strictObject({ userId: idSchema, version: z.number().int().min(0), appearance: assistantAppearanceSchema })
export const assistantAppearanceUpdateSchema = z.strictObject({ expectedUserId: idSchema, expectedVersion: z.number().int().min(0), appearance: assistantAppearanceSchema })
