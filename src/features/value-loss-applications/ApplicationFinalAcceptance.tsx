import { useState } from 'react'
import {
  valueLossApplicationAcceptanceDecisionSchema, valueLossApplicationDocumentTypesSchema,
  type valueLossApplicationResearchPackageSchema, type valueLossApplicationSourcesSchema,
} from '@hasarbotu/contracts'
import type { z } from 'zod'
import { moneyMinor } from '../cases/value-loss-calculator-form'
import { ApplicationPdfPreview } from './ApplicationDocuments'
import { errorText, request } from './applicationApi'

type Decision = z.infer<typeof valueLossApplicationAcceptanceDecisionSchema>
type DocumentSource = Extract<Decision['costSource'], { entryId: string }>
type Source = z.infer<typeof valueLossApplicationSourcesSchema>['sources'][number]
const currency = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' })

export function ApplicationFinalAcceptance({ applicationPath, packed, sources, canApprove, viewerId, busy, onSubmit }: {
  applicationPath: string; packed?: z.infer<typeof valueLossApplicationResearchPackageSchema>
  sources: Source[]; canApprove: boolean; viewerId?: string; busy: boolean
  onSubmit(sha256: string, damageRecord: string, decision: Decision): void
}) {
  const [costDraft, setCostDraft] = useState({ amount: '', reportPage: '', reason: '', confirmed: false })
  const [basis, setBasis] = useState<'report' | 'manual' | 'document'>('report')
  const [entry, setEntry] = useState('')
  const [preview, setPreview] = useState<{ source: Source; revision: { observationId: string } }>()
  const [reportOpen, setReportOpen] = useState(false)
  const [costSource, setCostSource] = useState<DocumentSource>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const context = packed?.context
  const reportSource = sources.find(source => source.id === context?.binding.entryId)
  const candidates = sources.filter(source => source.kind === 'document' && source.id !== reportSource?.id && /\.pdf$/iu.test(source.path))
  const review = valueLossApplicationAcceptanceDecisionSchema.safeParse({
    confirmed: costDraft.confirmed, repairAmountKurus: moneyMinor(costDraft.amount), reason: costDraft.reason,
    ...(basis !== 'manual' && { reportCostPage: Number(costDraft.reportPage) }),
    costSource: basis === 'document' ? costSource : { kind: basis },
  })
  const damageRecord = packed?.context?.damageRecord
  const accepted = packed?.decision

  async function openSource() {
    const source = candidates.find(item => item.id === entry)
    if (!source || loading) return
    setLoading(true); setError('')
    try {
      const { documents } = await request(applicationPath + '/document-types', valueLossApplicationDocumentTypesSchema)
      const observation = documents.find(document => document.entryId === entry)
      if (!observation) throw new Error('Bağlı PDF’nin güncel sürümü bulunamadı.')
      setPreview({ source, revision: { observationId: observation.observationId } })
    } catch (error) { setError(errorText(error)) }
    finally { setLoading(false) }
  }

  if (accepted) return <div className="vl-notice vl-notice--success" role="status">
    <strong>Nihai vaka kabulü kaydedildi</strong>
    <p>Onarım tutarı · {currency.format(accepted.decision.repairAmountKurus / 100)}</p>
    <details><summary>Kabul kaydı</summary>
      {'reportCostPage' in accepted.decision && <p>Eksper raporu · Sayfa {accepted.decision.reportCostPage}</p>}
      {'kind' in accepted.decision.costSource && accepted.decision.costSource.kind === 'manual' && <p>Tutar elle girildi.</p>}
      <p className="vl-wrap">{accepted.decision.reason}</p>
      {'entryId' in accepted.decision.costSource && <>
        <p>Ek onarım belgesi · Sayfa {accepted.decision.costSource.page}</p>
        <p className="vl-wrap">Onarım kaynağı SHA-256 · {accepted.decision.costSource.sha256}</p>
      </>}
      <p className="vl-wrap">Paket SHA-256 · {accepted.packageSha256}</p>
      <p>{new Date(accepted.approvedAt).toLocaleString('tr-TR')}</p>
    </details>
  </div>
  if (context?.technicalPilot) return <p className="vl-muted">Bu paket teknik pilot verileriyle dosyalandı. Nihai kabul için gerçek vaka kanıtları gerekir.</p>
  if (!packed || packed.researchStatus !== 'complete' || !context || !damageRecord || !reportSource) {
    return <p className="vl-muted">Nihai kabul için aidiyet incelemesini içeren tam araştırma paketi gerekir.</p>
  }
  if (!canApprove || viewerId === context.filedBy) {
    return <p className="vl-muted">Nihai kabulü, paketi dosyalayandan ayrı ve onay yetkisi olan eksper verir.</p>
  }

  return <fieldset className="vl-fields" disabled={busy || loading}>
    <legend>Nihai eksper kabulü</legend>
    {context.damageScope && <div className="vl-wide-field">
      <p>Hasar satırları · {context.damageScope.firstTablePage}–{context.damageScope.lastTablePage}. sayfa</p>
      <p>Rapordaki araç ifadesi · {context.damageScope.excerpt}</p>
    </div>}
    <label className="form-field">Tutarın dayanağı
      <select value={basis} onChange={event => {
        const next = event.target.value
        if (next === 'report' || next === 'manual' || next === 'document') {
          setBasis(next)
          setCostDraft(draft => ({ ...draft, confirmed: false }))
        }
      }}>
        <option value="report">Eksper raporu</option>
        <option value="manual">Manuel giriş</option>
        {candidates.length > 0 && <option value="document">Ek onarım belgesi</option>}
      </select>
    </label>
    <label className="form-field">Onarım tutarı (TL)
      <input aria-label="Onarım tutarı (TL)" inputMode="decimal" value={costDraft.amount}
        onChange={event => setCostDraft({ ...costDraft, amount: event.target.value, confirmed: false })} />
      <small>İskonto düşülmeden.</small>
    </label>
    <button className="button button--secondary vl-wide-field" onClick={() => setReportOpen(true)}>Pakete bağlı eksper raporunu aç</button>
    {basis !== 'manual' && <label className="form-field">Eksper raporunda tutarın dayanak sayfası
      <input type="number" min={1} max={10000} value={costDraft.reportPage}
        onChange={event => setCostDraft({ ...costDraft, reportPage: event.target.value, confirmed: false })} />
    </label>}
    {basis === 'document' && <>
      <label className="form-field">Onarım tutarını destekleyen bağlı PDF
        <select value={entry} onChange={event => { setEntry(event.target.value); setCostSource(undefined); setError('') }}>
          <option value="">Belge seçin</option>
          {candidates.map(source => <option value={source.id} key={source.id}>{source.path}</option>)}
        </select>
      </label>
      <button className="button button--secondary" disabled={!entry} onClick={() => void openSource()}>
        {loading ? 'Kaynak açılıyor…' : 'PDF’yi aç ve dayanak sayfasını seç'}
      </button>
      {costSource && <p role="status">Onarım tutarı dayanağı · Sayfa {costSource.page}</p>}
      {error && <p className="vl-notice vl-notice--error" role="alert">{error}</p>}
    </>}
    <label className="form-field vl-wide-field">
      {basis === 'manual' ? 'Manuel tutarın nasıl belirlendiği ve aidiyet gerekçesi' : 'Aidiyet ve tutar mutabakatının gerekçesi'}
      <textarea required minLength={10} maxLength={1000} value={costDraft.reason}
        onChange={event => setCostDraft({ ...costDraft, reason: event.target.value, confirmed: false })} />
    </label>
    <label className="vl-check">
      <input type="checkbox" checked={costDraft.confirmed}
        onChange={event => setCostDraft({ ...costDraft, confirmed: event.target.checked })} />
      Seçilen hasar satırlarının talep aracına ve doğruladığım onarım tutarının bu kazaya ait olduğunu onaylıyorum.
    </label>
    <button className="button button--primary" disabled={!review.success}
      onClick={() => { if (review.success) onSubmit(packed.sha256, damageRecord, review.data) }}>Nihai kabulü kaydet</button>
    {reportOpen && <ApplicationPdfPreview applicationPath={applicationPath} entryId={reportSource.id} name={reportSource.path}
      revision={{ sha256: context.binding.reportSha256 }} initialPage={Number(costDraft.reportPage) || context.damageScope?.firstTablePage || 1}
      onClose={() => setReportOpen(false)} {...(basis !== 'manual' && { onUsePage: (page: number) => {
        setCostDraft(draft => ({ ...draft, reportPage: String(page), confirmed: false }))
        setReportOpen(false)
      } })} />}
    {preview && <ApplicationPdfPreview key={preview.source.id} applicationPath={applicationPath} entryId={preview.source.id}
      name={preview.source.path} revision={preview.revision} initialPage={costSource?.page ?? 1} onClose={() => setPreview(undefined)}
      onUsePage={(page, sha256) => {
        setCostSource({ entryId: preview.source.id, observationId: preview.revision.observationId, page, sha256 })
        setCostDraft(draft => ({ ...draft, confirmed: false }))
        setPreview(undefined)
      }} />}
  </fieldset>
}
