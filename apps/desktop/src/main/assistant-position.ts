import { randomUUID } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import type { Point } from './assistant-policy.js'

const windowsRenameRetryMs = [25, 50, 100, 200]

async function replacePositionFile(temporary: string, file: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(temporary, file)
      return
    } catch (error) {
      const retryMs = windowsRenameRetryMs[attempt]
      const code = (error as NodeJS.ErrnoException).code
      // A reader can temporarily prevent Windows from replacing the destination.
      if (process.platform !== 'win32' || retryMs === undefined
        || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw error
      await delay(retryMs)
    }
  }
}

/** Coalesce movement while keeping atomic replacements strictly sequential. */
export function createAssistantPositionStore(file: string, onError: (error: unknown) => void) {
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`
  let pending: Point | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let writing: Promise<void> | undefined

  const flush = (): Promise<void> => {
    clearTimeout(timer)
    timer = undefined
    if (writing) return writing
    if (!pending) return Promise.resolve()
    writing = (async () => {
      while (pending) {
        const value = pending
        pending = undefined
        try {
          await writeFile(temporary, JSON.stringify(value), { encoding: 'utf8', mode: 0o600 })
          await replacePositionFile(temporary, file)
        } catch (error) {
          pending ??= value
          throw error
        } finally {
          await rm(temporary, { force: true })
        }
      }
    })().finally(() => { writing = undefined })
    return writing
  }

  return {
    save(point: Point) {
      pending = { x: point.x, y: point.y }
      clearTimeout(timer)
      timer = setTimeout(() => { void flush().catch(onError) }, 200)
    },
    flush,
  }
}
