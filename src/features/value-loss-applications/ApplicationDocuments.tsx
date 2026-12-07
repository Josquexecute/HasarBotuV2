import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, FileText, Folder, FolderOpen, Pencil, X } from 'lucide-react'
import { valueLossApplicationDocumentTypesSchema, valueLossArchivePdfPageSchema, type ValueLossDocumentType, type valueLossApplicationSourcesSchema } from '@hasarbotu/contracts'
import { LoadingState } from '../../components/StateViews'
import { ModalFrame } from '../../components/ModalFrame'
import { errorText, request } from './applicationApi'
import { documentTypeLabels } from './documentTypeLabels'

type Source = ReturnType<typeof valueLossApplicationSourcesSchema.parse>['sources'][number]
export type PdfRevision = { observationId: string } | { sha256: string }
type Classification = ReturnType<typeof valueLossApplicationDocumentTypesSchema.parse>['documents'][number]
const fileName = (path: string) => path.split('/').at(-1) || 'Kök klasör'

export function ApplicationDocuments({ applicationPath, sources, revision, canWrite, onAdd, onPreview, onReport }: {
  applicationPath: string; sources: Source[]; revision: number; canWrite: boolean
  onAdd(): void; onPreview(source: Source, revision: PdfRevision): void; onReport(entryId: string): void
}) {
  const [documents, setDocuments] = useState<Classification[]>()
  const [editing, setEditing] = useState<{ source: Source; classification: Classification }>()
  const [type, setType] = useState<ValueLossDocumentType | ''>('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [editError, setEditError] = useState('')
  const [message, setMessage] = useState('')
  const [reload, setReload] = useState(0)
  const route = applicationPath + '/document-types'
  useEffect(() => {
    const abort = new AbortController()
    void request(route, valueLossApplicationDocumentTypesSchema, abort.signal).then(result => setDocuments(result.documents))
      .catch(error => { if (!abort.signal.aborted) setError(errorText(error)) })
    return () => abort.abort()
  }, [route, revision, reload])

  async function save() {
    if (!editing || saving) return
    setSaving(true); setEditError('')
    const { entryId, observationId, documentType } = editing.classification
    try {
      const result = await request(route, valueLossApplicationDocumentTypesSchema, undefined, {
        entryId, observationId, documentType: type || null, previousType: documentType,
      })
      setDocuments(result.documents)
      setEditing(undefined)
      setMessage('Belge türü kaydedildi.')
    } catch (error) { setEditError(errorText(error)) }
    finally { setSaving(false) }
  }

  const byEntry = new Map(documents?.map(item => [item.entryId, item]))
  return <section className="vl-surface">
    <header className="vl-section-heading vl-content">
      <div><h2>Başvuru belgeleri</h2><p>Eksper raporunu ve incelemede kullanılacak diğer kaynakları belirleyin.</p></div>
      {canWrite && <button className="button button--primary" onClick={onAdd}><FolderOpen size={16} /> Arşivden belge ekle</button>}
    </header>
    {message && <p className="vl-notice vl-notice--success vl-inset" role="status">{message}</p>}
    {error && <div className="vl-notice vl-notice--error vl-inset" role="alert">{error}
      <button className="text-button" onClick={() => { setError(''); setReload(value => value + 1) }}>Tekrar dene</button></div>}
    {sources.length === 0 ? <div className="vl-empty"><FileText size={26} /><strong>Henüz belge eklenmedi</strong><p>Başlamak için arşivden bir eksper raporu ekleyin.</p></div>
      : <ul className="vl-documents">
        {sources.map(source => {
          const classification = byEntry.get(source.id)
          const pdf = source.kind === 'document' && /\.pdf$/iu.test(source.path)
          const name = fileName(source.path)
          const typeLabel = classification?.documentType ? documentTypeLabels[classification.documentType] : documents ? 'Türü belirlenmedi' : error ? 'Tür bilgisi alınamadı' : 'Tür yükleniyor…'
          const parent = source.path.split('/').slice(0, -1).join(' / ')
          return <li key={source.id} className="vl-document">
            <span className="vl-document-icon">{source.kind === 'folder' ? <Folder size={19} /> : <FileText size={19} />}</span>
            <div className="vl-document-name"><strong>{name}</strong><small>{source.kind === 'folder' ? 'Kaynak klasör' : parent || 'Arşiv kökü'}</small></div>
            {source.kind === 'document' && <span className="vl-document-type">{typeLabel}
              {canWrite && classification && <button className="icon-button" aria-label={name + ' belge türünü düzenle'} title="Belge türünü düzenle" onClick={() => {
                setEditing({ source, classification }); setType(classification.documentType ?? ''); setMessage(''); setEditError('')
              }}><Pencil size={15} /></button>}</span>}
            {pdf && <div className="vl-actions"><button className="button button--secondary" disabled={!classification} onClick={() => classification && onPreview(source, { observationId: classification.observationId })}>PDF’yi aç</button>
              {canWrite && <button className="text-button" onClick={() => onReport(source.id)}>Raporu incele <ChevronRight size={15} /></button>}</div>}
          </li>
        })}
      </ul>}
    {editing && <ModalFrame labelledBy="vl-type-title" className="vl-dialog" busy={saving} onClose={() => setEditing(undefined)}>
      <header className="modal__header"><h2 id="vl-type-title">Belge türünü düzenle</h2><button className="icon-button" aria-label="Kapat" disabled={saving} onClick={() => setEditing(undefined)}><X size={19} /></button></header>
      <form onSubmit={event => { event.preventDefault(); void save() }}>
        <div className="modal__body vl-dialog-body">
          <p className="vl-wrap">{fileName(editing.source.path)}</p>
          <label className="form-field">Belge türü<select aria-label="Belge türü" value={type} disabled={saving} onChange={event => setType(event.target.value as ValueLossDocumentType | '')}>
            <option value="">Türü belirlenmedi</option>{Object.entries(documentTypeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          {editError && <p className="vl-notice vl-notice--error" role="alert">{editError}</p>}
        </div>
        <footer className="modal__footer"><button type="button" className="button button--secondary" disabled={saving} onClick={() => setEditing(undefined)}>Vazgeç</button>
          <button className="button button--primary" disabled={saving || type === (editing.classification.documentType ?? '')}>{saving ? 'Kaydediliyor…' : 'Türü kaydet'}</button></footer>
      </form>
    </ModalFrame>}
  </section>
}

export function ApplicationPdfPreview({ applicationPath, entryId, name, initialPage, revision, onClose, onUsePage }: {
  applicationPath: string; entryId: string; name: string; initialPage: number; revision: PdfRevision; onClose(): void
  onUsePage?(page: number, sha256: string): void
}) {
  const [page, setPage] = useState(initialPage)
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState<ReturnType<typeof valueLossArchivePdfPageSchema.parse>>()
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(false)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    const query = new URLSearchParams({ page: String(page), ...revision })
    void request(applicationPath + '/sources/' + entryId + '/pdf?' + query, valueLossArchivePdfPageSchema, abort.signal)
      .then(setResult).catch(error => { if (!abort.signal.aborted) setError(errorText(error)) })
    return () => abort.abort()
  }, [applicationPath, entryId, page, revision, retry])
  const lastPage = result ? Math.min(result.pageCount, 10_000) : 0
  function move(next: number) { setResult(undefined); setLoaded(false); setError(''); setPage(next) }
  return <ModalFrame labelledBy="vl-pdf-title" className="vl-dialog vl-dialog--pdf" onClose={onClose}>
    <header className="modal__header"><h2 id="vl-pdf-title">{fileName(name)}</h2><button className="icon-button" aria-label="Kapat" onClick={onClose}><X size={19} /></button></header>
    <div className="vl-pdf-tools vl-toolbar">
      <button className="icon-button" aria-label="Önceki sayfa" disabled={!result || result.page <= 1} onClick={() => result && move(result.page - 1)}><ChevronLeft size={18} /></button>
      <span>{result ? `Sayfa ${result.page} / ${lastPage}` : `Sayfa ${page}`}</span>
      <button className="icon-button" aria-label="Sonraki sayfa" disabled={!result || result.page >= lastPage} onClick={() => result && move(result.page + 1)}><ChevronRight size={18} /></button>
      <button className="text-button" aria-pressed={zoom} onClick={() => setZoom(value => !value)}>{zoom ? 'Sayfaya sığdır' : 'Yakınlaştır'}</button>
    </div>
    <div className={`modal__body vl-pdf-stage ${zoom ? 'vl-pdf-stage--zoom' : ''}`}>
      {result ? <img src={result.src} alt={`${fileName(name)}, sayfa ${result.page}`} onLoad={() => setLoaded(true)}
        onError={() => { setResult(undefined); setLoaded(false); setError('PDF sayfası görüntülenemedi.') }} />
        : error ? <div className="vl-empty" role="alert"><p>{error}</p><button className="button button--secondary" onClick={() => { setError(''); setRetry(value => value + 1) }}>Yeniden dene</button></div>
          : <LoadingState label="PDF sayfası açılıyor" />}
    </div>
    {onUsePage && <footer className="modal__footer">
      <button className="button button--primary" disabled={!loaded || !result?.sha256} onClick={() => {
        if (loaded && result?.sha256) onUsePage(result.page, result.sha256)
      }}>Bu sayfayı onarım tutarına dayanak göster</button>
    </footer>}
  </ModalFrame>
}
