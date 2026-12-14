import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CasePlateCorrection } from './CasePlateCorrection'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it.each([503, 404, 403])('only retries a transient initial correction read after HTTP %i', async status => {
  const correction = { version: 3, locationVersion: 2, availability: 'ready', plate: '34 ABC 123', pendingPlate: null, issue: null }
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status })).mockResolvedValueOnce(Response.json({ correction }))
  vi.stubGlobal('fetch', fetcher)
  render(<CasePlateCorrection caseId="case-id" plate={correction.plate} onUpdated={vi.fn()} />)
  await act(async () => {})
  expect(screen.queryByRole('button')).toBeNull()
  await act(async () => { window.dispatchEvent(new Event('online')) })
  expect(fetcher).toHaveBeenCalledTimes(status === 503 ? 2 : 1)
  if (status === 503) expect(screen.getByRole('button', { name: 'Plakayı Düzelt' })).toBeEnabled()
})

it('never converts a correction draft into cancellation of a coworker’s request', async () => {
  const ready = { version: 3, locationVersion: 2, availability: 'ready', plate: '34 ABC 123', pendingPlate: null as string | null, issue: null }
  let correction = ready
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ correction }))
  vi.stubGlobal('fetch', fetcher)
  render(<CasePlateCorrection caseId="case-id" plate={ready.plate} onUpdated={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Plakayı Düzelt' }))
  fireEvent.change(screen.getByLabelText('Düzeltme nedeni'), { target: { value: 'Ruhsat kontrol edildi' } })
  await act(async () => {})
  correction = { ...ready, version: 4, pendingPlate: '34 ABC 456', availability: 'pending' }
  fireEvent(window, new Event('focus'))
  expect(await screen.findByRole('alert')).toHaveTextContent('başka bir işlemde değişti')
  expect(screen.queryByRole('button', { name: 'Düzeltme isteğini iptal et' })).toBeNull()
  fireEvent.submit(screen.getByRole('button', { name: 'Kapat' }).closest('form')!)
  expect(fetcher.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Kapat' }))
  fireEvent.click(screen.getByRole('button', { name: 'Plaka düzeltme bekliyor' }))
  expect(screen.getByLabelText('İptal nedeni')).toHaveValue('')
})

it('lets the authorized opener submit a foreign plate and see the pending request', async () => {
  const ready = { version: 3, locationVersion: 2, availability: 'ready', plate: '34 ABC 123', pendingPlate: null as string | null, issue: null }
  let correction = ready
  const fetcher = vi.fn((_url: string, request: RequestInit) => {
    if (request.method === 'POST') {
      expect(JSON.parse(String(request.body))).toEqual({ action: 'correct_plate', correctedPlate: 'B-AB 1234',
        expectedVersion: 3, expectedLocationVersion: 2, explanation: 'Ruhsat kontrol edildi' })
      correction = { ...ready, availability: 'pending', pendingPlate: 'B-AB 1234' }
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    return Promise.resolve(Response.json({ correction }))
  })
  vi.stubGlobal('fetch', fetcher)
  render(<CasePlateCorrection caseId="case-id" plate={ready.plate} onUpdated={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Plakayı Düzelt' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Doğru plaka' }), { target: { value: 'B-AB 1234' } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Düzeltme nedeni' }), { target: { value: 'Ruhsat kontrol edildi' } })
  fireEvent.click(screen.getByRole('button', { name: 'Düzeltmeyi iste' }))
  expect(await screen.findByRole('button', { name: 'Plaka düzeltme bekliyor' })).toBeInTheDocument()
})
