import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { OpenCaseFolderButton } from './OpenCaseFolderButton'

it('opens the registered folder without triggering the containing row', async () => {
  const caseId = '01900000-0000-7000-8000-000000000001'
  const openRow = vi.fn()
  window.hasarbotuFolders = { open: vi.fn() }
  const date = '2026-10-01T00:00:00Z'
  const location = { caseId, storageRootKey: 'office', relativePath: '2026/34ABC123', version: 1, verificationStatus: 'verified', source: 'system', createdAt: date, updatedAt: date }
  const fetchLocation = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ location }))
  try {
    render(<div onClick={openRow}><OpenCaseFolderButton caseId={caseId} /></div>)
    fireEvent.click(screen.getByRole('button', { name: 'Klasörü Aç' }))
    await waitFor(() => expect(window.hasarbotuFolders?.open).toHaveBeenCalledWith('office', '2026/34ABC123'))
    expect(openRow).not.toHaveBeenCalled()
  } finally { fetchLocation.mockRestore(); delete window.hasarbotuFolders }
})
