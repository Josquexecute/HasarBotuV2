import { afterEach, expect, it, vi } from 'vitest'
import { browseCaseFiles } from './caseFileApi'

const request = { caseId: 'test-case', action: 'download', path: ['Belgeler', 'Tutanak.pdf'], locationVersion: 3 } as const

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([
  [401, 'unauthorized', 'Oturumunuz sona erdi. Yeniden giriş yapın.'],
  [503, 'case_not_fresh', 'Dosyalar henüz eşitlenmedi. Biraz sonra yeniden deneyin.'],
])('surfaces a download rejection from the server (%s)', async (status, code, message) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code }, { status })))
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

  await expect(browseCaseFiles(request)).resolves.toMatchObject({ kind: 'error', message })
  expect(click).not.toHaveBeenCalled()
})

it.each([[206, 'bytes 0-0/300'], [416, 'bytes */0']])('starts a native download after the range check (%s)', async (status, contentRange) => {
  const fetcher = vi.fn().mockResolvedValue(new Response(null, { status, headers: { 'content-range': contentRange } }))
  vi.stubGlobal('fetch', fetcher)
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

  await expect(browseCaseFiles(request)).resolves.toEqual({ kind: 'downloaded' })
  expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('/test-case/documents/explorer/download?'),
    expect.objectContaining({ headers: { range: 'bytes=0-0' } }))
  expect(click).toHaveBeenCalledTimes(1)
})
