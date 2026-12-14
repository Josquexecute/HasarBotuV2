import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { casePlateCorrectionStateSchema, MAX_PLATE_LENGTH } from '@hasarbotu/contracts'
import { ModalFrame } from '../../components/ModalFrame'
import { useVisibleRefresh } from '../../data/useVisibleRefresh'
import { trackingRequest } from '../tracking/trackingApi'

type Correction = ReturnType<typeof casePlateCorrectionStateSchema.parse>['correction']

export function CasePlateCorrection({ caseId, plate, onUpdated }: { caseId: string; plate: string; onUpdated(): void }) {
  const [correction, setCorrection] = useState<Correction>(null)
  const [open, setOpen] = useState(false)
  const [newPlate, setNewPlate] = useState('')
  const [explanation, setExplanation] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const path = `cases/${encodeURIComponent(caseId)}/plate-correction`
  const refresh = useCallback(() => setRevision(value => value + 1), [])

  useEffect(() => {
    const controller = new AbortController()
    void trackingRequest(path, undefined, controller.signal).then(result => {
      const current = casePlateCorrectionStateSchema.parse(result).correction
      if (controller.signal.aborted) return
      if (current && current.plate !== plate) onUpdated()
      setCorrection(current)
    }).catch(() => { /* The current server may not expose this action yet. */ })
    return () => controller.abort()
  }, [path, plate, revision, onUpdated])
  useVisibleRefresh(refresh, correction !== null && (open || correction.availability === 'pending'))

  if (!correction) return null
  const { availability, pendingPlate, issue, version, locationVersion } = correction
  const canSubmit = availability === 'ready' || availability === 'pending' && locationVersion !== null
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit || saving) return
    setSaving(true)
    setError('')
    try {
      await trackingRequest(path, { expectedVersion: version, expectedLocationVersion: locationVersion, explanation: explanation.trim(),
        ...(pendingPlate ? { action: 'cancel' } : { action: 'correct_plate', correctedPlate: newPlate.trim() }) })
      setOpen(false)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Plaka düzeltme işlemi kaydedilemedi.')
    } finally {
      setSaving(false)
      refresh()
    }
  }

  return <>
    <button className="button button--secondary" type="button" onClick={() => {
      setNewPlate(''); setExplanation(''); setError(''); setOpen(true); refresh()
    }}>{pendingPlate ? 'Plaka düzeltme bekliyor' : 'Plakayı Düzelt'}</button>
    {open && <ModalFrame className="modal--case-form" labelledBy="case-plate-correction-title" busy={saving} onClose={() => setOpen(false)}>
      <form onSubmit={submit}>
        <header className="modal__header"><h2 id="case-plate-correction-title">Plakayı Düzelt</h2></header>
        <div className="modal__body">
          <p>Mevcut plaka <strong>{correction.plate}</strong></p>
          {availability === 'waiting_for_folder' && <p role="status">Ofis taramasının pCloud klasörünü doğrulaması bekleniyor.</p>}
          {availability === 'busy' && <p role="status">Devam eden dosya işlemi bitince plakayı düzeltebilirsiniz.</p>}
          {pendingPlate && <p role="status">{pendingPlate} plakası için düzeltme bekleniyor. {issue}</p>}
          {availability === 'ready' && <label className="form-field"><span>Doğru plaka</span>
            <input required maxLength={MAX_PLATE_LENGTH} disabled={saving} value={newPlate} onChange={event => setNewPlate(event.target.value)} />
          </label>}
          {canSubmit && <label className="form-field"><span>{pendingPlate ? 'İptal nedeni' : 'Düzeltme nedeni'}</span>
            <textarea required minLength={3} maxLength={1000} disabled={saving} value={explanation} onChange={event => setExplanation(event.target.value)} />
          </label>}
          {error && <p role="alert">{error}</p>}
        </div>
        <footer className="modal__footer">
          <button className="button button--secondary" type="button" disabled={saving} onClick={() => setOpen(false)}>Kapat</button>
          {canSubmit && <button className="button button--primary" type="submit" disabled={saving || explanation.trim().length < 3 || !pendingPlate && !newPlate.trim()}>
            {pendingPlate ? 'Düzeltme isteğini iptal et' : 'Düzeltmeyi iste'}</button>}
        </footer>
      </form>
    </ModalFrame>}
  </>
}
