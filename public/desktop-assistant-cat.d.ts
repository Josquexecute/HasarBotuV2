import type { DesktopCatSettings, DesktopCatColors } from '@hasarbotu/contracts/assistant-appearance'

export function drawAssistantCat(context: CanvasRenderingContext2D, size: number, coat?: NonNullable<DesktopCatSettings['coat']>,
  pose?: { colors?: DesktopCatColors | undefined; accent?: string | undefined }): void
