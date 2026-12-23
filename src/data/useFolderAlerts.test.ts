import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useFolderAlerts } from './useFolderAlerts'

const session = vi.hoisted(() => ({
  mode: 'api', user: { roles: ['admin'], organizationId: 'office', id: 'user' }, reportUnauthorized: vi.fn(),
}))
vi.mock('../app/sessionContext', () => ({ useSession: () => session }))
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

it.each([401, 403, 503])('retains previous alerts only for temporary failures (%i)', async status => {
  const report = { items: [], notices: ['Kaynak kontrolü sürüyor.'], scannedAt: null, sourceCheckedAt: null }
  const request = vi.fn().mockResolvedValueOnce(Response.json(report)).mockResolvedValueOnce(new Response(null, { status }))
  vi.stubGlobal('fetch', request)
  const { result } = renderHook(useFolderAlerts)
  await waitFor(() => expect(result.current?.data).toEqual(report))
  act(() => result.current!.reload())
  await waitFor(() => expect(result.current?.failed).toBe(true))
  expect(result.current?.data).toEqual(status === 503 ? report : undefined)
  expect(session.reportUnauthorized).toHaveBeenCalledTimes(status === 401 ? 1 : 0)
})
