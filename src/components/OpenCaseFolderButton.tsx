import { useState } from 'react'
import { FolderOpen } from 'lucide-react'
import type { CaseFolderIdentity, CaseLocationResponse } from '@hasarbotu/contracts'

declare global {
  interface Window {
    hasarbotuFolders?: { open(key: string, path: string, chooseRoot?: boolean, identity?: CaseFolderIdentity): Promise<'opened' | 'folder_unavailable' | 'folder_identity_unverified' | 'cancelled'> }
  }
}

export function OpenCaseFolderButton({ caseId, compact = false }: { caseId: string; compact?: boolean }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [canChooseRoot, setCanChooseRoot] = useState(false)
  async function readLocation() {
    const response = await fetch('/api/v1/cases/' + encodeURIComponent(caseId) + '/location?folderIdentity=true', { credentials: 'include', cache: 'no-store' })
    if (response.status === 404) return null
    if (!response.ok) throw new Error()
    return (await response.json() as CaseLocationResponse).location
  }

  async function openFolder(chooseRoot = false) {
    setError('')
    setCanChooseRoot(false)
    const folders = window.hasarbotuFolders
    if (!folders) {
      setError('Klasörü açmak için masaüstü uygulamasını kullanın.')
      return
    }
    setBusy(true)
    try {
      const location = await readLocation()
      if (!location) { setError('Bu dosyanın kayıtlı klasör konumu yok.'); return }
      if (location.verificationStatus !== 'verified' || !location.folderIdentity) {
        setError('Klasör kimliği doğrulanmadı. Klasör Bağlantıları’nı kontrol edin.')
        return
      }
      let result
      if (chooseRoot) {
        result = await folders.open(location.storageRootKey, location.relativePath, true, location.folderIdentity)
      } else {
        result = await folders.open(location.storageRootKey, location.relativePath, false, location.folderIdentity)
        if (result === 'folder_unavailable' || result === 'folder_identity_unverified') {
          const current = await readLocation()
          if (current?.verificationStatus === 'verified' && current.folderIdentity && current.version !== location.version) {
            result = await folders.open(current.storageRootKey, current.relativePath, false, current.folderIdentity)
          }
        }
      }
      if (result === 'folder_identity_unverified') {
        setError('Yerel klasör kimliği doğrulanamadı.')
        setCanChooseRoot(true)
      }
      if (result === 'folder_unavailable') {
        setError(chooseRoot ? 'Dosya klasörü seçilen konumda bulunamadı.' : 'Kayıtlı klasör bu bilgisayarda açılamadı. pCloud bağlantısını ve eşitlemeyi kontrol edip yeniden deneyin.')
        setCanChooseRoot(true)
      }
    } catch {
      setError('Klasör açılamadı. Bağlantıyı ve klasör konumunu kontrol edin.')
    } finally {
      setBusy(false)
    }
  }
  return <span className="case-folder-action" onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    <button className={compact ? 'icon-button' : 'button button--secondary'} type="button" disabled={busy} onClick={() => void openFolder()} title="Dosya Gezgini’nde aç" aria-label="Klasörü Aç"><FolderOpen size={15} />{!compact && 'Klasörü Aç'}</button>
    {error && <span role="alert">{error}</span>}
    {canChooseRoot && <button className="button button--secondary" type="button" disabled={busy} onClick={() => void openFolder(true)}>Ana klasörü değiştir</button>}
  </span>
}
