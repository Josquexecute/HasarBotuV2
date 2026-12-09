import { useEffect, useRef } from 'react'
import type { AssistantAppearance, DesktopCatColors, DesktopCatSettings } from '@hasarbotu/contracts/assistant-appearance'
import { AssistantSkinEngine, drawAssistantAppearance, assistantEyeColor } from '../../../public/desktop-assistant-appearance.js'
import { drawAssistantCat } from '../../../public/desktop-assistant-cat.js'

export function AssistantCharacterPreview({ appearance, coat, colors }: {
  appearance: AssistantAppearance
  coat?: DesktopCatSettings['coat'] | undefined
  colors?: DesktopCatColors | undefined
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const target = canvas.current
    const context = target?.getContext('2d')
    if (!target || !context) return
    const ratio = window.devicePixelRatio || 1
    target.width = target.height = Math.round(120 * ratio)
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    if (appearance.character === 'cat') {
      drawAssistantCat(context, 120, coat ?? appearance.catCoat, { colors, accent: appearance.accentColor })
      return
    }
    let active = true
    const bot = new AssistantSkinEngine()
    bot.bodyColor = [1, 3, 5].map(i => parseInt(appearance.characterColor.slice(i, i + 2), 16) / 255)
    bot.eyeColor = assistantEyeColor(appearance.characterColor, appearance.eyeColor)
    const draw = (skin?: HTMLImageElement) => {
      if (!active) return
      context.clearRect(0, 0, 120, 120)
      drawAssistantAppearance(context, 120, bot, appearance.accentColor, skin)
      bot.draw(context, 120, 120)
    }
    draw()
    if (appearance.customImage) {
      const image = new Image()
      image.onload = () => { if (active) draw(image) }
      image.src = appearance.customImage
    }
    return () => { active = false }
  }, [appearance, coat, colors])
  return <canvas ref={canvas} className="assistant-skin-preview" width={120} height={120} role="img" aria-label={appearance.character === 'cat' ? 'Kedi tüy deseni önizlemesi' : 'Touch kaplama önizlemesi'} />
}
