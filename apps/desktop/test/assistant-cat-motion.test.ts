import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'

const source = readFileSync(new URL('../../../public/desktop-assistant-cat-motion.js', import.meta.url), 'utf8')
const Cat = new Function(source.replace('export class', 'class') + '; return AssistantCatMotion')()

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('blinks while awake and suspends motion while hidden, sleeping or reduced', () => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0)
  vi.stubGlobal('requestAnimationFrame', vi.fn())
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  const cat = new Cat({}, vi.fn())
  cat.resume()
  vi.advanceTimersByTime(3_500)
  expect(cat.pose.blink).toBe(true)
  vi.advanceTimersByTime(130)
  expect(cat.pose.blink).toBe(false)
  cat.drag(-1)
  expect(cat.pose.carry).toBe(-1)
  cat.release()
  expect(cat.pose.carry).toBe(0)
  vi.advanceTimersByTime(120_000)
  expect(cat.pose.sleeping).toBe(true)
  expect(cat.pose.blink).toBe(false)
  cat.pointer({})
  cat.tapPaw('left')
  expect(cat.pose.sleeping).toBe(true)
  expect(cat.pose.paw).toBeUndefined()
  cat.activity()
  expect(cat.pose.sleeping).toBe(false)
  cat.configure(true)
  cat.drag(1)
  expect(cat.pose.carry).toBe(0)
  cat.pause()
  expect(vi.getTimerCount()).toBe(0)
})

it('varies click and idle poses without starting reactions in reduced motion', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  vi.spyOn(Math, 'random').mockReturnValue(0)
  vi.stubGlobal('requestAnimationFrame', (step: FrameRequestCallback) =>
    setTimeout(() => step(performance.now()), 16))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  const cat = new Cat({}, vi.fn())
  cat.resume()
  const taps = new Set()
  for (let i = 0; i < 6; i++) {
    cat.press()
    vi.advanceTimersByTime(208)
    taps.add(cat.pose.reaction?.kind)
    vi.advanceTimersByTime(1_600)
  }
  expect(taps.size).toBe(6)
  expect(taps.has(undefined)).toBe(false)
  const idle = new Set()
  for (let i = 0; i < 60; i++) {
    vi.advanceTimersByTime(1_000)
    if (cat.pose.reaction) idle.add(cat.pose.reaction.kind)
  }
  expect(idle.size).toBeGreaterThanOrEqual(4)
  cat.configure(true)
  cat.press()
  expect(cat.pose.reaction).toBeUndefined()
  cat.pause()
  expect(vi.getTimerCount()).toBe(0)
})
