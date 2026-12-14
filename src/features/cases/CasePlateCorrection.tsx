import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { casePlateCorrectionStateSchema, MAX_PLATE_LENGTH } from '@hasarbotu/contracts'
import { ModalFrame } from '../../components/ModalFrame'
import { useVisibleRefresh } from '../../data/useVisibleRefresh'
import { TrackingHttpError, trackingRequest } from '../tracking/trackingApi'

type Correction = ReturnType<typeof casePlateCorrectionStateSchema.parse>['correction']

export function CasePlateCorrection({ caseId, plate, onUpdated }: { caseId: string; plate: string; onUpdated(): void }) {
  const [correction, setCorrection] = useState<Correction>(null)
  const [opened, setOpened] = useState<Correction>(null)
  const [readFailed, setReadFailed] = useState(false)
  const [newPlate, setNewPlate] = useState('')
  const [explanation, setExplanation] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const path = `cases/${encodeURIComponent(caseId)}/plate-correction`
  const refresh = useCallback(() => setRevision(value => value + 1), [])
  const reading = useRef(false)
  const refreshIdle = useCallback(() => { if (!reading.current) refresh() }, [refresh])

  useEffect(() => {
    const controller = new AbortController()
    reading.current = true
    void trackingRequest(path, undefined, controller.signal).then(result => {
      const current = casePlateCorrectionStateSchema.parse(result).correction
      if (controller.signal.aborted) return
      if (current && current.plate !== plate) onUpdated()
      setCorrection(current)
      setReadFailed(false)
    }).catch((failure: unknown) => {
      if (controller.signal.aborted) return
      if (failure instanceof TypeError || failure instanceof TrackingHttpError && failure.status >= 500) {
        setReadFailed(true)
      } else {
        // Older servers and users without access have no correction action.
        setReadFailed(false)
        setCorrection(null)
        setOpened(null)
      }
    }).finally(() => { if (!controller.signal.aborted) reading.current = false })
    return () => controller.abort()
  }, [path, plate, revision, onUpdated])
  useVisibleRefresh(refreshIdle, !saving && (readFailed || opened !== null || correction?.availability === 'pending'))

  if (!correction) return null
  const { availability, pendingPlate, issue, version, locationVersion } = correction
  // A refresh must never turn a correction into a cancellation or target a replacement request.
  const changed = opened !== null && (opened.pendingPlate !== pendingPlate || opened.plate !== correction.plate
    || opened.pendingPlate !== null && (opened.version !== version || opened.locationVersion !== locationVersion))
  const canSubmit = !changed && !readFailed && (availability === 'ready' || availability === 'pending' && locationVersion !== null)
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit || saving) return
    setSaving(true)
    setError('')
    try {
      await trackingRequest(path, { expectedVersion: version, expectedLocationVersion: locationVersion, explanation: explanation.trim(),
        ...(pendingPlate ? { action: 'cancel' } : { action: 'correct_plate', correctedPlate: newPlate.trim() }) })
      setOpened(null)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Plaka düzeltme işlemi kaydedilemedi.')
    } finally {
      setSaving(false)
      refresh()
    }
  }

  return <>
    <button className="button button--secondary" type="button" onClick={() => {
      setNewPlate(''); setExplanation(''); setError(''); setOpened(correction); refresh()
    }}>{pendingPlate ? 'Plaka düzeltme bekliyor' : 'Plakayı Düzelt'}</button>
    {opened && <ModalFrame className="modal--case-form" labelledBy="case-plate-correction-title" busy={saving} onClose={() => setOpened(null)}>
      <form onSubmit={submit}>
        <header className="modal__header"><h2 id="case-plate-correction-title">Plakayı Düzelt</h2></header>
        <div className="modal__body">
          <p>Mevcut plaka <strong>{correction.plate}</strong></p>
          {availability === 'waiting_for_folder' && <p role="status">Ofis taramasının pCloud klasörünü doğrulaması bekleniyor.</p>}
          {availability === 'busy' && <p role="status">Devam eden dosya işlemi bitince plakayı düzeltebilirsiniz.</p>}
          {pendingPlate && <p role="status">{pendingPlate} plakası için düzeltme bekleniyor. {issue}</p>}
          {changed && <p role="alert">Plaka düzeltme isteği başka bir işlemde değişti. Güncel isteği kontrol etmek için pencereyi kapatıp yeniden açın.</p>}
          {readFailed && <p role="alert">Güncel klasör durumu alınamadı. Bağlantı kurulunca yeniden denenecek.</p>}
          {!changed && availability === 'ready' && <label className="form-field"><span>Doğru plaka</span>
            <input required maxLength={MAX_PLATE_LENGTH} disabled={saving} value={newPlate} onChange={event => setNewPlate(event.target.value)} />
          </label>}
          {!changed && (availability === 'ready' || pendingPlate) && <label className="form-field"><span>{pendingPlate ? 'İptal nedeni' : 'Düzeltme nedeni'}</span>
            <textarea required minLength={3} maxLength={1000} disabled={saving} value={explanation} onChange={event => setExplanation(event.target.value)} />
          </label>}
          {error && <p role="alert">{error}</p>}
        </div>
        <footer className="modal__footer">
          <button className="button button--secondary" type="button" disabled={saving} onClick={() => setOpened(null)}>Kapat</button>
          {canSubmit && <button className="button button--primary" type="submit" disabled={saving || explanation.trim().length < 3 || !pendingPlate && !newPlate.trim()}>
            {pendingPlate ? 'Düzeltme isteğini iptal et' : 'Düzeltmeyi iste'}</button>}
        </footer>
      </form>
    </ModalFrame>}
  </>
}
