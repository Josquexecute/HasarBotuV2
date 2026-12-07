import { useState } from 'react'
import { caseResearchTsbCapture, type CaseResearchTsbCapture, type CaseResearchTsbQuery } from '@hasarbotu/contracts'
import { readResearchPng } from './MarketCaptureForm'

export function TsbBrowserCapture({ query, busy, save }: {
  query: CaseResearchTsbQuery; busy: boolean; save(capture: CaseResearchTsbCapture, done: () => void): void
}) {
  const historical = query.period.kind === 'historical'
  const [image, setImage] = useState<{ data: string; at: string }>()
  const [url, setUrl] = useState('')
  const [code, setCode] = useState(query.vehicle.code ?? '')
  const [price, setPrice] = useState('')
  const [publishedOn, setPublishedOn] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [message, setMessage] = useState('')

  function add(file?: File) {
    if (!file || busy) return
    const at = new Date().toISOString()
    void readResearchPng(file).then(data => { setImage({ data, at }); setConfirmed(false); setMessage('TSB görüntüsü eklendi.') },
      () => setMessage('600 KB altında bir PNG kırpımı seçin.'))
  }

  function submit() {
    if (!image || !confirmed) return
    const match = /^(?:₺\s*)?(\d+|\d{1,3}(?:\.\d{3})+)(?:,(\d{2}))?\s*(?:TL)?$/iu.exec(price.trim())
    const amountKurus = match ? Number(match[1]!.replaceAll('.', '') + (match[2] ?? '00')) : 0
    let canonical: URL
    try { canonical = new URL(url.trim()) }
    catch { setMessage('TSB Excel bağlantısını kontrol edin.'); return }
    const workbookPath = historical ? /^\/content\/InsuranceArchives\/(?:[a-z0-9._-]|%20)+\.xlsx?$/iu
      : /^\/content\/InsuranceExcelFiles\/[a-z0-9._-]+\.xlsx?$/iu
    if (canonical.origin !== 'https://www.tsb.org.tr' || canonical.username || canonical.password || canonical.search || canonical.hash
      || !workbookPath.test(canonical.pathname)) {
      setMessage('Resmî TSB Excel bağlantısı gerekiyor.')
      return
    }
    const capture = caseResearchTsbCapture.safeParse({
      ...query, vehicle: { ...query.vehicle, code: code.trim() }, channel: 'operator-browser', observedAt: image.at, screenshot: image.data, amountKurus, url: canonical.href,
      ...(historical ? { publishedOn } : {}),
    })
    if (!capture.success) { setMessage('Ekrandaki tutarı ve yayın tarihini kontrol edin.'); return }
    save(capture.data, () => { setImage(undefined); setConfirmed(false); setMessage('TSB kanıtı kaydedildi.') })
  }

  return <fieldset className="value-loss-calculator__fields" disabled={busy}>
    <legend>{historical ? 'Kaza günü TSB' : 'Güncel TSB'} · Tarayıcı kanıtı</legend>
    <a className="button button--secondary" href={historical ? 'https://www.tsb.org.tr/tr/kasko-arsiv-listesi' : 'https://www.tsb.org.tr/tr/kasko-deger-listesi'} target="_blank" rel="noreferrer">Resmî TSB sayfasını aç</a>
    <p>{query.vehicle.modelYear} · {query.vehicle.brand} · {query.vehicle.type} · {query.vehicle.code}
      {query.period.kind === 'historical' && ` · ${query.period.day}`}</p>
    <div tabIndex={0} onPaste={event => {
      const png = Array.from(event.clipboardData.files).find(file => file.type === 'image/png')
      if (png) { event.preventDefault(); add(png) }
    }}><span>Seçimleri, kodu ve tutarı gösteren PNG kırpımını yapıştırın.</span>
      <input aria-label="TSB PNG ekran kırpımı" type="file" accept="image/png" onChange={event => add(event.target.files?.[0])} />
    </div>
    {!query.vehicle.code && <label className="form-field"><span>TSB araç kodu</span><input value={code} onChange={event => { setCode(event.target.value); setConfirmed(false) }} /></label>}
    <label className="form-field"><span>TSB Excel bağlantısı</span><input type="url" maxLength={500} value={url} onChange={event => { setUrl(event.target.value); setConfirmed(false) }} /></label>
    <label className="form-field"><span>Ekrandaki kasko bedeli (TL)</span><input inputMode="decimal" value={price} onChange={event => { setPrice(event.target.value); setConfirmed(false) }} /></label>
    {historical && <label className="form-field"><span>Arşiv yayın tarihi</span><input type="date" value={publishedOn} onChange={event => { setPublishedOn(event.target.value); setConfirmed(false) }} /></label>}
    <label className="value-loss-calculator__check"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> TSB ekranındaki araç, dönem, tutar ve Excel bağlantısını karşılaştırdım.</label>
    <button className="button button--secondary" type="button" disabled={!image || !confirmed || !code || !url || !price || (historical && !publishedOn)} onClick={submit}>TSB kanıtını doğrula ve kaydet</button>
    {message && <span role="status">{message}</span>}
  </fieldset>
}
