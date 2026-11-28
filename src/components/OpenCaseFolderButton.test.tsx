import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { expect, it, vi } from 'vitest'
import { OpenCaseFolderButton } from './OpenCaseFolderButton'

it('opens the central case documents without triggering the containing row', () => {
  const openRow = vi.fn()
  render(<MemoryRouter><div onClick={openRow}><OpenCaseFolderButton caseId="case-a" /></div></MemoryRouter>)
  const link = screen.getByRole('link', { name: 'Klasörü Aç' })
  expect(link).toHaveAttribute('href', '/dosyalar/case-a?tab=documents')
  fireEvent.click(link)
  expect(openRow).not.toHaveBeenCalled()
})

it('uses the assistant action when opened from the Touch panel', () => {
  const open = vi.fn()
  render(<OpenCaseFolderButton caseId="case-a" onOpen={open} />)
  fireEvent.click(screen.getByRole('button', { name: 'Klasörü Aç' }))
  expect(open).toHaveBeenCalledOnce()
})
