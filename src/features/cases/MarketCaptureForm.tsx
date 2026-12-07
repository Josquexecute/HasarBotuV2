import { useState } from 'react'
import { readListingText } from './listingText'
import { CASE_RESEARCH_MARKET_PNG_MAX_BYTES, caseResearchMarketApproval, caseResearchMarketCapture, parseManualListingUrl, type CaseResearchMarketApproval, type CaseResearchMarketCapture, type ValueLossMarketCandidate } from '@hasarbotu/contracts'

type Vehicle = CaseResearchMarketCapture['vehicle']
const listingFields = {
  brand: 'Marka', model: 'Model', trim: 'Donanım', engine: 'Motor', fuel: 'Yakıt',
  transmission: 'Şanzıman', body: 'Kasa tipi', damageHistory: 'Hasar geçmişi',
} as const

async function localKey(value: string) {
  const bytes = new TextEncoder().encode(value.trim().normalize('NFC').toLocaleLowerCase('tr-TR'))
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('')
}
export function readResearchPng(file: File, maxBytes = 600_000): Promise<string> {
  if (file.type !== 'image/png' || file.size > maxBytes) return Promise.reject(new Error('capture_limit'))
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

export function MarketCaptureForm({ url, vehicle, candidatePrice, candidateMileage, candidate, approval, disabled, onApprove, onSave }: {
  url: string; vehicle: Omit<Vehicle, 'mileageKm'> & { mileageKm: number | null }; candidatePrice?: number; candidateMileage?: number; disabled: boolean;
  onSave(capture: CaseResearchMarketCapture, clear: () => void): void
  candidate?: ValueLossMarketCandidate | undefined
  approval?: CaseResearchMarketApproval | undefined
  onApprove?(capture: CaseResearchMarketApproval, clear: () => void): void
}) {
  const [listingVehicle, setListingVehicle] = useState(() => Object.fromEntries(
    (Object.keys(listingFields) as (keyof typeof listingFields)[]).map(key => [key, approval?.vehicle[key] ?? candidate?.vehicle?.[key] ?? '']),
  ) as Record<keyof typeof listingFields, string>)
  const [modelYear, setModelYear] = useState(String(approval?.vehicle.modelYear ?? candidate?.vehicle?.modelYear ?? ''))
  const [reviewNote, setReviewNote] = useState(approval?.reviewNote ?? '')
  const [screenshot, setScreenshot] = useState('')
  const knownPrice = approval?.priceKurus ?? candidate?.amountKurus ?? candidatePrice
  const [price, setPrice] = useState(() => knownPrice === undefined ? '' : String(knownPrice / 100).replace('.', ','))
  const [mileage, setMileage] = useState(String(approval?.vehicle.mileageKm ?? candidate?.mileageKm ?? candidate?.vehicle?.mileageKm ?? candidateMileage ?? ''))
  const [listingDate, setListingDate] = useState(approval?.listingDate ?? candidate?.listingDate ?? '')
  const [seller, setSeller] = useState('')
  const [visual, setVisual] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [sourceText, setSourceText] = useState('')
  const priceMatch = /^(?:₺\s*)?(\d{1,9}|\d{1,3}(?:\.\d{3}){1,2})(?:,(\d{1,2}))?\s*(?:TL|₺)?$/iu.exec(price.trim())
  const priceKurus = priceMatch ? Number(priceMatch[1]!.replaceAll('.', '') + (priceMatch[2] ?? '').padEnd(2, '0')) : 0
  const mileageMatch = /^(\d{1,8}|\d{1,2}(?:\.\d{3}){2}|\d{1,3}\.\d{3})\s*(?:km)?$/iu.exec(mileage.trim())
  const mileageKm = mileageMatch ? Number(mileageMatch[1]!.replaceAll('.', '')) : undefined

  function importSourceText() {
    setConfirmed(false)
    const { id, price, mileage, listingDate, modelYear, ...details } = readListingText(sourceText)
    const listing = parseManualListingUrl(url)
    if (id && listing && /^\d+$/u.test(listing.id) && listing.id !== id) {
      setFeedback('Kopyalanan ilan numarası bağlantıyla eşleşmiyor.')
      return
    }
    if (Object.keys(details).length === 0 && !price && !mileage && !listingDate && !modelYear) {
      setFeedback('Aktarılabilecek etiketli ilan bilgisi bulunamadı.')
      return
    }
    if (price) setPrice(price)
    if (mileage) setMileage(mileage)
    if (listingDate) setListingDate(listingDate)
    if (modelYear) setModelYear(modelYear)
    setListingVehicle(previous => ({ ...previous, ...details }))
    setSourceText('')
    setFeedback('İlan alanları aktarıldı. PNG ile karşılaştırıp eksikleri tamamlayın.')
  }
  function add(file?: File) {
    if (!file || disabled) return
    void readResearchPng(file, CASE_RESEARCH_MARKET_PNG_MAX_BYTES).then(value => { setScreenshot(value); setFeedback('Ekran kırpımı eklendi.'); setConfirmed(false) },
      () => setFeedback('En fazla 630 KB boyutunda bir PNG kırpımı seçin.'))
  }

  const ready = (vehicle.mileageKm !== null || reviewNote.trim().length >= 10) && priceKurus > 0 && mileageKm !== undefined
    && confirmed && Boolean(listingDate) && /^\d{4}$/u.test(modelYear)
    && Object.entries(listingVehicle).every(([key, value]) => key === 'damageHistory' || Boolean(value.trim()))
    && Boolean((seller.trim() || approval?.sellerKey) && (visual.trim() || approval?.visualKey))

  function submit(withEvidence: boolean) {
    if (!ready || mileageKm === undefined) return
    const snapshot = { url, vehicle: { ...listingVehicle, modelYear: Number(modelYear), mileageKm },
      listingDate, confirmed: true, priceKind: 'full', priceKurus, reviewNote: reviewNote.trim() || undefined }
    void Promise.all([
      seller.trim() || !approval ? localKey(seller) : approval.sellerKey,
      visual.trim() || !approval ? localKey(visual) : approval.visualKey,
    ]).then(([sellerKey, visualKey]) => {
      const input = { ...snapshot, sellerKey, visualKey }
      const clear = () => {
        setScreenshot(''); setConfirmed(false)
        setFeedback(withEvidence ? 'İlan kanıtı kaydedildi.' : 'Emsal onayı kaydedildi.')
      }
      if (withEvidence) {
        const parsed = caseResearchMarketCapture.safeParse({ ...input, screenshot })
        if (parsed.success) onSave(parsed.data, clear)
        else setFeedback('İlan bilgilerini ve PNG dosyasını kontrol edin.')
      } else {
        const parsed = caseResearchMarketApproval.safeParse(input)
        if (parsed.success) onApprove?.(parsed.data, clear)
        else setFeedback('İlan bilgilerini kontrol edin.')
      }
    }).catch(() => setFeedback('Yerel kanıt anahtarı oluşturulamadı.'))
  }

  return <fieldset className="value-loss-calculator__fields" disabled={disabled}>
    <legend>İlan kanıtı</legend>
    <p>İlan numarası, fiyat ve araç bilgilerini gösteren PNG kırpımını ekleyin. Kimlik ve iletişim bilgilerini kırpımın dışında bırakın.</p>
    <label className="form-field"><span>İlan sayfasından kopyalanan etiketli bilgiler</span>
      <textarea maxLength={12000} value={sourceText} onChange={event => setSourceText(event.target.value)} />
    </label>
    <button className="button button--secondary" type="button" disabled={!sourceText.trim()} onClick={importSourceText}>İlan bilgilerini aktar</button>
    <div tabIndex={0} onPaste={event => {
      const png = Array.from(event.clipboardData.files).find(file => file.type === 'image/png')
      if (png) { event.preventDefault(); add(png) }
    }}>
      <span>PNG ekran kırpımını buraya yapıştırın</span>
      <input aria-label="PNG ekran kırpımı" type="file" accept="image/png" onChange={event => add(event.target.files?.[0])} />
    </div>
    <label className="form-field"><span>İlan fiyatı (TL)</span><input inputMode="decimal" value={price} onChange={event => { setPrice(event.target.value); setConfirmed(false) }} /></label>
    <label className="form-field"><span>İlan kilometresi</span><input inputMode="numeric" value={mileage} onChange={event => { setMileage(event.target.value); setConfirmed(false) }} /></label>
    <label className="form-field"><span>İlan tarihi</span><input type="date" value={listingDate} onChange={event => { setListingDate(event.target.value); setConfirmed(false) }} /></label>
    <label className="form-field"><span>İlan model yılı</span><input inputMode="numeric" value={modelYear}
      onChange={event => { setModelYear(event.target.value); setConfirmed(false) }} /></label>
    {(Object.keys(listingFields) as (keyof typeof listingFields)[]).map(key => <label key={key} className="form-field">
      <span>İlan · {listingFields[key]}</span>
      <input maxLength={120} value={listingVehicle[key]} placeholder={key === 'damageHistory' ? 'Bilinmiyor' : vehicle[key]} onChange={event => {
        setListingVehicle(previous => ({ ...previous, [key]: event.target.value })); setConfirmed(false)
      }} />
    </label>)}
    <label className="form-field"><span>Emsal uygunluk gerekçesi</span>
      <textarea maxLength={500} value={reviewNote} onChange={event => { setReviewNote(event.target.value); setConfirmed(false) }} />
      {vehicle.mileageKm === null && <small>Referans kilometre bilinmiyor. Diğer doğrulanmış kriterlere göre uygunluk gerekçesini yazın.</small>}
      <small>Hasar geçmişi eksik veya farklıysa ya da kilometre farkı 100.000'i aşıyorsa kaynak dayanağını yazın.</small>
    </label>
    <label className="form-field"><span>Satıcı takma kodu</span><input maxLength={60} value={seller} onChange={event => { setSeller(event.target.value); setConfirmed(false) }} /></label>
    <label className="form-field"><span>Görsel takma kodu</span><input maxLength={60} value={visual} onChange={event => { setVisual(event.target.value); setConfirmed(false) }} /></label>
    <small>Aynı satıcı veya aynı kaynak görsel için aynı yerel kodu kullanın. Kişi adı yazmayın.</small>
    <label className="value-loss-calculator__check"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
      Kaynağa erişim ve kanıt alma iznim var. İlanın aktif olduğunu ve ilandaki güncel tutarın aracın tam satış fiyatı olduğunu doğruladım. Araç bilgilerini kaynakla karşılaştırdım.
    </label>
    {onApprove && <button className="button button--secondary" type="button" disabled={!ready} onClick={() => submit(false)}>Emsal onayını kaydet</button>}
    <button className="button button--secondary" type="button" disabled={!ready || !screenshot} onClick={() => submit(true)}>İlan kanıtını kaydet</button>
    {feedback && <span role="status">{feedback}</span>}
  </fieldset>
}
