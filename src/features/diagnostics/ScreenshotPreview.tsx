import { useEffect, useRef, type PointerEvent } from 'react'

export function ScreenshotPreview({ png,onEdit }: { png: string; onEdit(value: string): void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const start = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    let cancelled = false
    const image = new Image()
    image.onload = () => {
      const target = canvas.current
      if (cancelled || !target) return
      target.width = image.width
      target.height = image.height
      const context = target.getContext('2d')
      context?.drawImage(image,0,0)
    }
    image.src = 'data:image/png;base64,' + png
    return () => { cancelled = true }
  },[png])
  function position(event: PointerEvent<HTMLCanvasElement>) {
    const target = event.currentTarget,bounds = target.getBoundingClientRect()
    return { x: (event.clientX-bounds.left)*target.width/bounds.width,y: (event.clientY-bounds.top)*target.height/bounds.height }
  }
  return <canvas ref={canvas} aria-label="Ekran görüntüsü önizlemesi" style={{ maxWidth: '100%',height: 'auto',touchAction: 'none' }}
    onPointerDown={event => { start.current = position(event);event.currentTarget.setPointerCapture(event.pointerId) }}
    onPointerCancel={() => { start.current = null }}
    onPointerUp={event => {
      const from = start.current
      start.current = null
      if (!from) return
      const target = event.currentTarget, end = position(event), context = target.getContext('2d')
      if (!context) return
      context.fillStyle = '#000'
      const left = Math.floor(Math.min(from.x,end.x)), top = Math.floor(Math.min(from.y,end.y))
      context.fillRect(left,top,Math.ceil(Math.max(from.x,end.x))-left,Math.ceil(Math.max(from.y,end.y))-top)
      onEdit(target.toDataURL('image/png').split(',')[1]!)
    }} />
}
