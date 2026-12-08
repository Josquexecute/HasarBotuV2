import { ASSISTANT_SIZE, assistantGaze, type Point } from './assistant-policy.js'

export const ASSISTANT_NEAR_GAZE_MS = 80
export const ASSISTANT_FAR_GAZE_MS = 320
const INTERACTION_RADIUS = ASSISTANT_SIZE * 4

/** Keep nearby interactions responsive; sample distant pointer activity less often. */
export function createAssistantGazeTracker(options: {
  enabled: () => boolean
  cursor: () => Point
  position: () => Point
  interactive?: () => boolean
  send: (gaze: Point & { moved?: boolean }) => void
}) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let previous: Point | undefined
  let previousCursor: Point | undefined
  let activeUntil = 0
  const stop = () => { clearTimeout(timer); timer = undefined }
  const tick = () => {
    timer = undefined
    if (!options.enabled()) return
    const cursor = options.cursor()
    const position = options.position()
    const gaze = assistantGaze(cursor, position)
    const interactive = options.interactive?.()
    const moved = !!previousCursor && (cursor.x !== previousCursor.x || cursor.y !== previousCursor.y)
    if (interactive && moved) activeUntil = performance.now() + 280
    if (gaze.x !== previous?.x || gaze.y !== previous.y || interactive && moved) {
      previous = gaze
      options.send(interactive ? { ...gaze, moved } : gaze)
    }
    previousCursor = cursor
    const distance = Math.hypot(cursor.x - position.x - ASSISTANT_SIZE / 2, cursor.y - position.y - ASSISTANT_SIZE / 2)
    timer = setTimeout(tick, interactive ? (performance.now() < activeUntil ? 16 : 24)
      : distance <= INTERACTION_RADIUS ? ASSISTANT_NEAR_GAZE_MS : ASSISTANT_FAR_GAZE_MS)
  }
  return {
    start() { stop(); previous = previousCursor = undefined; activeUntil = 0; tick() },
    stop,
  }
}
