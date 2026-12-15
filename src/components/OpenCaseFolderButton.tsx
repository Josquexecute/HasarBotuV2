import { useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'
import { FolderOpen, X } from 'lucide-react'
import type { CaseFolderIdentity } from '@hasarbotu/contracts'
import type { FolderOpenNotice } from './openCaseFolder'

declare global {
  interface Window {
    hasarbotuFolders?: { open(key: string, path: string, chooseRoot?: boolean, identity?: CaseFolderIdentity): Promise<'opened' | 'folder_unavailable' | 'folder_identity_unverified' | 'cancelled'> }
  }
}

export function OpenCaseFolderButton({ caseId, compact = false, onDocuments }: { caseId: string; compact?: boolean; onDocuments?: (caseId: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<(FolderOpenNotice & { caseId: string }) | null>(null)

  async function openFolder(chooseRoot = false) {
    setNotice(null)
    setBusy(true)
    try {
      const { openCaseFolder } = await import('./openCaseFolder')
      const result = await openCaseFolder(caseId, chooseRoot)
      if (result) setNotice({ ...result, caseId })
    } catch {
      setNotice({ message: 'Klasör açılamadı. Bağlantıyı ve klasör konumunu kontrol edin.', caseId })
    } finally {
      setBusy(false)
    }
  }
  return <span className="case-folder-action" onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    <button className={compact ? 'icon-button' : 'button button--secondary'} type="button" disabled={busy} onClick={() => void openFolder()} title="Dosya Gezgini’nde aç" aria-label="Klasörü Aç"><FolderOpen size={15} />{!compact && 'Klasörü Aç'}</button>
    {notice?.caseId === caseId && createPortal(<div className="case-folder-notice">
      <span role="alert">{notice.message}</span>
      <button className="icon-button" type="button" aria-label="Bildirimi kapat" onClick={() => setNotice(null)}><X size={15} /></button>
      <div className="case-folder-notice__actions">
        {onDocuments
          ? <button type="button" className="button button--secondary" onClick={() => { setNotice(null); onDocuments(caseId) }}>Evrak sekmesine git</button>
          : <Link className="button button--secondary" to={`/dosyalar/${encodeURIComponent(caseId)}?tab=documents`} onClick={() => setNotice(null)}>Evrak sekmesine git</Link>}
        {notice.canChooseRoot && <button className="button button--secondary" type="button" onClick={() => void openFolder(true)}>Ana klasörü değiştir</button>}
      </div>
    </div>, document.body)}
  </span>
}
