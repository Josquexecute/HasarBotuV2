import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { OpenCaseFolderButton } from './OpenCaseFolderButton'
import { MemoryRouter, useLocation } from 'react-router'

const caseId = '01900000-0000-7000-8000-000000000001'
const date = '2026-10-01T00:00:00Z'
const folderIdentity = { kind: 'workspace', workspaceId: caseId }
const location = { caseId, storageRootKey: 'office', relativePath: '2026/34ABC123', version: 1, verificationStatus: 'verified', folderIdentity, source: 'system', createdAt: date, updatedAt: date }

it('opens the registered folder without triggering the containing row', async () => {
  const openRow = vi.fn()
  window.hasarbotuFolders = { open: vi.fn() }
  const fetchLocation = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ location }))
  try {
    render(<div onClick={openRow}><OpenCaseFolderButton caseId={caseId} /></div>)
    fireEvent.click(screen.getByRole('button', { name: 'Klasörü Aç' }))
    await waitFor(() => expect(window.hasarbotuFolders?.open).toHaveBeenCalledWith('office', '2026/34ABC123', false, folderIdentity))
    expect(openRow).not.toHaveBeenCalled()
  } finally { fetchLocation.mockRestore(); delete window.hasarbotuFolders }
})

it('opens the updated registered path when the folder moved during the first open', async () => {
  const movedPath = '2026 OFİS/Ekim 2026/34ABC123'
  const open = vi.fn<NonNullable<Window['hasarbotuFolders']>['open']>()
    .mockResolvedValueOnce('folder_unavailable').mockResolvedValueOnce('opened')
  window.hasarbotuFolders = { open }
  const fetchLocation = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(Response.json({ location }))
    .mockResolvedValueOnce(Response.json({ location: { ...location, relativePath: movedPath, version: 2 } }))
  try {
    render(<OpenCaseFolderButton caseId={caseId} />)
    fireEvent.click(screen.getByRole('button', { name: 'Klasörü Aç' }))
    await waitFor(() => expect(open).toHaveBeenNthCalledWith(2, 'office', movedPath, false, folderIdentity))
    expect(screen.queryByRole('alert')).toBeNull()
  } finally { fetchLocation.mockRestore(); delete window.hasarbotuFolders }
})

it.each([
  [undefined, 'Sunucu klasör kimliği göndermedi.'],
  [null, 'Bu dosyanın doğrulanmış klasör kimliği yok.'],
])('keeps a missing folder identity out of the case row (%s)', async (identity, message) => {
  const open = vi.fn()
  const openRow = vi.fn()
  window.hasarbotuFolders = { open }
  const fetchLocation = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ location: { ...location, folderIdentity: identity } }))
  try {
    render(<MemoryRouter><div data-testid="case-row" onClick={openRow}><OpenCaseFolderButton caseId={caseId} compact /></div></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Klasörü Aç' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByTestId('case-row')).not.toContainElement(screen.getByRole('alert'))
    expect(screen.getByRole('link', { name: 'Evrak sekmesine git' })).toHaveAttribute('href', `/dosyalar/${caseId}?tab=documents`)
    fireEvent.click(screen.getByRole('button', { name: 'Bildirimi kapat' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(open).not.toHaveBeenCalled()
    expect(openRow).not.toHaveBeenCalled()
  } finally { fetchLocation.mockRestore(); delete window.hasarbotuFolders }
})

it.each([
  ['missing', 'Klasör kayıtlı konumda doğrulanamadı.'],
  ['pending', 'Klasör doğrulaması bekleniyor.'],
])('opens documents in the app for a %s folder without activating the row', async (verificationStatus, message) => {
  const openRow = vi.fn()
  const fetchLocation = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ location: { ...location, verificationStatus } }))
  window.hasarbotuFolders = { open: vi.fn() }
  function CurrentRoute() {
    const route = useLocation()
    return <output>{route.pathname}{route.search}</output>
  }
  try {
    render(<MemoryRouter initialEntries={['/dosyalar']}><CurrentRoute /><div onClick={openRow}><OpenCaseFolderButton caseId={caseId} /></div></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Klasörü Aç' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(window.hasarbotuFolders.open).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('link', { name: 'Evrak sekmesine git' }))
    expect(await screen.findByText(`/dosyalar/${caseId}?tab=documents`)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(openRow).not.toHaveBeenCalled()
  } finally { fetchLocation.mockRestore(); delete window.hasarbotuFolders }
})
