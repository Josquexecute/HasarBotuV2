import { FolderOpen } from 'lucide-react'
import { Link } from 'react-router'

export function OpenCaseFolderButton({ caseId, compact = false, onOpen }: { caseId: string; compact?: boolean; onOpen?: () => void }) {
  const attributes = { className: compact ? 'icon-button' : 'button button--secondary', title: 'Dosyanın evrakını aç', 'aria-label': 'Klasörü Aç' }
  const label = <><FolderOpen size={15} />{!compact && 'Klasörü Aç'}</>
  return <span className="case-folder-action" onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    {onOpen ? <button {...attributes} type="button" onClick={onOpen}>{label}</button>
      : <Link {...attributes} to={`/dosyalar/${encodeURIComponent(caseId)}?tab=documents`}>{label}</Link>}
  </span>
}
