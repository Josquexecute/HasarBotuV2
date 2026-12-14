import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CasePlateCorrection } from './CasePlateCorrection'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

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
