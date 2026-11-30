import { useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { caseLocationResponseSchema } from '@hasarbotu/contracts'

declare global {
  interface Window {
    hasarbotuFolders?: { open(key: string, path: string): Promise<void> }
  }
}

export function OpenCaseFolderButton({ caseId, compact = false }: { caseId: string; compact?: boolean }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function openFolder() {
    setError('')
    if (!window.hasarbotuFolders) {
      setError('Klasörü açmak için masaüstü uygulamasını kullanın.')
      return
    }
    setBusy(true)
    try {
      const response = await fetch('/api/v1/cases/' + encodeURIComponent(caseId) + '/location', { credentials: 'include', cache: 'no-store' })
      if (response.status === 404) { setError('Bu dosyanın kayıtlı klasör konumu yok.'); return }
      if (!response.ok) throw new Error()
      const { location } = caseLocationResponseSchema.parse(await response.json())
      await window.hasarbotuFolders.open(location.storageRootKey, location.relativePath)
    } catch {
      setError('Klasör açılamadı. Bağlantıyı ve klasör konumunu kontrol edin.')
    } finally {
      setBusy(false)
    }
  }
  return <span className="case-folder-action" onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    <button className={compact ? 'icon-button' : 'button button--secondary'} type="button" disabled={busy} onClick={openFolder} title="Dosya Gezgini’nde aç" aria-label="Klasörü Aç"><FolderOpen size={15} />{!compact && 'Klasörü Aç'}</button>
    {error && <span role="alert">{error}</span>}
  </span>
}
