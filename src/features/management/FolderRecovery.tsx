import { useContext, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { FolderAlertsContext } from '../../data/useFolderAlerts'
import { Copy, Search } from 'lucide-react'
import { folderCheckSchema, folderManagementResponseSchema, type FolderManagementResponse, type FolderManagementDecision } from '@hasarbotu/contracts'
import { trackingRequest } from '../tracking/trackingApi'
import { ModalFrame } from '../../components/ModalFrame'
import { OpenCaseFolderButton } from '../../components/OpenCaseFolderButton'

const statusLabels = {
  verified: 'Bağlantı doğrulanmış',
  needs_check: 'Kontrol gerekiyor',
  manually_archived: 'Elle arşivlenmiş',
}
const alertSearchKey = (value: string) => value.toLocaleUpperCase('tr-TR').replace(/[\s./-]+/g, '')

function scanResult(data: FolderManagementResponse, latest = false, archiveAudit = false) {
  const check = data.latestCheck
  if (!check) return ''
  if (!check.completedAt) return 'Ofis taraması beklemede. Sonucu Bul ile yenileyebilirsiniz.'
  const heading = latest ? 'Son ofis taraması ' + new Date(check.completedAt).toLocaleString('tr-TR') + ' tarihinde tamamlandı.' : 'Ofis taraması tamamlandı.'
  if (archiveAudit) return [heading, `İnceleme listesinde ${data.items.length}${data.truncated ? '+' : ''} kayıt kaldı.`].join(' ')
  const unresolved = data.items.filter(item => item.disposition !== 'removed' && item.status === 'needs_check').length
  return [heading, unresolved ? `Bu plakada hâlâ kontrol gereken ${unresolved} kayıt var.` : 'Arama sonucunda kayıtlı bağlantı durumlarını görebilirsiniz.'].join(' ')
}
const pause = (signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const abort = () => { clearTimeout(timer); reject(new DOMException('İşlem iptal edildi.', 'AbortError')) }
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve() }, 1500)
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) abort()
})

export function FolderRecovery() {
  const alerts = useContext(FolderAlertsContext)
  const report = alerts?.data
  const [alertText, setAlertText] = useState('')
  const [alertState, setAlertState] = useState('')
  const [alertReason, setAlertReason] = useState('')
  const allAlerts = report?.items ?? []
  const states = allAlerts.filter(item => item.lifecycleStatus)
  const open = states.filter(item => item.lifecycleStatus === 'open').length
  const reasons = new Map<string, number>()
  for (const item of allAlerts) for (const { title } of item.reasons) reasons.set(title, (reasons.get(title) ?? 0) + 1)
  const query = alertSearchKey(alertText)
  const visible = allAlerts.filter(item =>
    (!query || alertSearchKey(item.plate).includes(query) || alertSearchKey(item.office ?? '').includes(query)) &&
    (!alertState || item.lifecycleStatus === alertState) &&
    (!alertReason || item.reasons.some(reason => reason.title === alertReason)))
  const filters = useRef<HTMLFormElement>(null)
  const [search, setSearch] = useState('')
  const [data, setData] = useState<FolderManagementResponse | null>(null)
  const [includeRemoved, setIncludeRemoved] = useState(false)
  const [archiveAudit, setArchiveAudit] = useState(false)
  const [decision, setDecision] = useState<{ item: FolderManagementResponse['items'][number]; action: FolderManagementDecision['action'] } | null>(null)
  const [reason, setReason] = useState<FolderManagementDecision['reason']>('missing_folder')
  const [explanation, setExplanation] = useState('')
  const [correctedPlate, setCorrectedPlate] = useState('')
  const [acknowledged, setAcknowledged] = useState(false)
  const [decisionError, setDecisionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])

  const load = async (plate: string, signal: AbortSignal, audit = archiveAudit, after?: string) => folderManagementResponseSchema.parse(await trackingRequest(
    'administration/folder-management?' + new URLSearchParams(audit ? { archiveAudit: 'true', ...(after ? { after } : {}) }
      : { search: plate, includeRemoved: String(includeRemoved) }), undefined, signal, { 'x-hasarbotu-plate-correction': '1' }))

  async function scan(plate: string, audit: boolean, signal: AbortSignal) {
    const requested = folderCheckSchema.parse(await trackingRequest('administration/folder-recovery/check', {}, signal))
    if (signal.aborted) return
    setNotice('Ofis klasörleri kontrol ediliyor…')
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      const response = await load(plate, signal, audit)
      if (signal.aborted) return
      setData(response)
      if (response.latestCheck?.id === requested.id && response.latestCheck.completedAt) {
        alerts?.reload()
        setNotice(scanResult(response, false, audit))
        return
      }
      await pause(signal)
    }
    setNotice('Ofis taraması beklemede. Sonucu Bul ile yenileyebilirsiniz.')
  }

  async function run(check: boolean, audit = archiveAudit, after?: string, plate = search.trim()) {
    if ((!audit && !plate) || controller.current) return
    const current = new AbortController()
    controller.current = current
    setBusy(true); setChecking(check); setError(''); setNotice('')
    try {
      if (!check) {
        const response = await load(plate, current.signal, audit, after)
        if (!current.signal.aborted) {
          const updated = after && data ? { ...response, items: [...data.items, ...response.items] } : response
          setArchiveAudit(audit); setData(updated); setNotice(scanResult(updated, true, audit))
          if (plate !== search.trim()) filters.current?.scrollIntoView?.({ block: 'start' })
        }
      } else await scan(plate, audit, current.signal)
    } catch (cause) {
      if (!current.signal.aborted) { setNotice(''); setError(cause instanceof Error ? cause.message : 'Klasör kontrolü yapılamadı.') }
    } finally {
      if (!current.signal.aborted) { setBusy(false); setChecking(false) }
      if (controller.current === current) controller.current = null
    }
  }

  function choose(item: FolderManagementResponse['items'][number], action: FolderManagementDecision['action']) {
    setDecision({ item, action }); setReason(action === 'dispute' || action === 'correct_plate' ? 'wrong_link' : 'missing_folder')
    setExplanation(''); setCorrectedPlate(''); setAcknowledged(false); setDecisionError('')
  }

  async function copyPath(path: string) {
    try {
      await navigator.clipboard.writeText(path)
      setError(''); setNotice('Kayıtlı göreli klasör yolu kopyalandı.')
    } catch { setError('Yol kopyalanamadı. Tablodaki yolu seçip kopyalayın.') }
  }

  async function saveDecision() {
    if (!decision || !acknowledged || explanation.trim().length < 3 || controller.current) return
    const fields = { expectedVersion: decision.item.version, reason, explanation: explanation.trim() }
    const expectedLocationVersion = decision.item.locationVersion
    const nextPlate = correctedPlate.trim()
    if (decision.action === 'correct_plate' && (!expectedLocationVersion || !nextPlate)) return
    const payload: FolderManagementDecision = decision.action === 'correct_plate'
      ? { ...fields, action: decision.action, expectedLocationVersion: expectedLocationVersion!, correctedPlate: nextPlate,
        ...(decision.item.pendingCorrectedPlate !== undefined ? { renameFolder: true as const } : {}) }
      : { ...fields, action: decision.action, expectedLocationVersion }
    const scanForMissingFolder = decision.action === 'dispute' && reason === 'missing_folder'
    const current = new AbortController()
    controller.current = current
    setBusy(true); setDecisionError(''); setError(''); setNotice('')
    let saved = false
    try {
      await trackingRequest(`administration/folder-management/${encodeURIComponent(decision.item.caseId)}/decision`, payload, current.signal)
      saved = true
      setDecision(null); setData(null)
      if (decision.action === 'correct_plate') {
        setSearch(nextPlate); setArchiveAudit(false)
        setNotice('Plaka düzeltme isteği kaydedildi. Ofis taraması klasörün kimliğini doğrulayınca plaka ve klasör bağlantısı güncellenir. Sonucu Bul ile yenileyebilirsiniz.')
        setData(await load(nextPlate, current.signal, false))
        return
      }
      if (decision.item.pendingCorrectedPlate && decision.action === 'dispute') {
        setSearch(decision.item.plate); setArchiveAudit(false)
        setNotice('Plaka düzeltme isteği iptal edildi. Kayıtlı klasörün yeniden doğrulaması sıraya alındı.')
        setData(await load(decision.item.plate, current.signal, false))
        return
      }
      if (scanForMissingFolder) {
        setChecking(true)
        await scan(search.trim(), archiveAudit, current.signal)
        return
      }
      setNotice(decision.action === 'remove'
        ? 'Kayıt bottan kaldırıldı. Otomatik tarama geri getirmez. Geri almak için “Kaldırılanları da göster” seçeneğini kullanın. Diskteki klasörler ve kayıt geçmişi korundu.'
        : decision.action === 'recover'
          ? 'Geri getirme izni kaydedildi. “Kontrol et ve düzelt” ile klasör kimliğini doğrulatın; doğrulama tamamlanana kadar kayıt arşivde kalır.'
          : 'Kayıtlı klasörün yeniden doğrulaması sıraya alındı; klasöre yazma işlemleri doğrulama bekler. Sonucu Bul ile yenileyin. Klasör taşındıysa “Kontrol et ve düzelt” işlemini kullanın.')
      setData(await load(search.trim(), current.signal))
    } catch (cause) {
      if (!current.signal.aborted) {
        const message = cause instanceof Error ? cause.message : 'İşlem yapılamadı.'
        if (saved && scanForMissingFolder) {
          setNotice('')
          setError('Yeniden doğrulama kaydedildi, ofis taraması tamamlanamadı. Kontrol et ve düzelt ile yeniden deneyin. ' + message)
        } else if (saved) setError('Karar kaydedildi, liste yenilenemedi. Bul ile yenileyin. ' + message)
        else setDecisionError(message)
      }
    } finally {
      if (!current.signal.aborted) { setBusy(false); setChecking(false) }
      if (controller.current === current) controller.current = null
    }
  }

  return <section className="office-table-panel folder-recovery">
    {alerts && <section className="folder-alerts" aria-label="Klasör uyarıları">
      <header className="panel-heading">
        <div><h2>Klasör uyarıları{report && ` (${report.items.length})`}</h2>
          {report && <span>Son tam tarama {report.scannedAt ? new Date(report.scannedAt).toLocaleString('tr-TR') : 'bilinmiyor'}
            {report.sourceCheckedAt && ` · Kaynak kontrolü ${new Date(report.sourceCheckedAt).toLocaleString('tr-TR')}`}</span>}
        </div>
        <button type="button" className="button button--secondary" onClick={alerts.reload}>Listeyi yenile</button>
      </header>
      {alerts.failed ? <p role="alert">Uyarılar güncellenemedi. {report && 'Önceki sonuçlar gösteriliyor. '}Bağlantıyı kontrol edip listeyi yenileyin.</p>
        : !report && <p role="status">Klasör uyarıları yükleniyor…</p>}
      {report?.notices.map(text => <p key={text} role="alert">{text}</p>)}
      {report && !report.items.length && !alerts.failed && !report.notices.length && <p>Bekleyen klasör uyarısı yok.</p>}
      {!!allAlerts.length && <div className="folder-alerts__filters">
        <label>Uyarılarda ara<input type="search" maxLength={40} placeholder="Plaka veya dosya no" value={alertText} onChange={event => setAlertText(event.target.value)} /></label>
        {!!states.length && <label>Dosya durumu<select value={alertState} onChange={event => setAlertState(event.target.value)}>
          <option value="">Tümü ({allAlerts.length})</option><option value="open">Açık ({open})</option>
          <option value="closed">Kapalı ({states.length - open})</option>
        </select></label>}
        <label>Uyarı türü<select value={alertReason} onChange={event => setAlertReason(event.target.value)}>
          <option value="">Tüm uyarılar</option>
          {alertReason && !reasons.has(alertReason) && <option value={alertReason}>{alertReason} (0)</option>}
          {[...reasons].map(([title, count]) => <option key={title} value={title}>{title} ({count})</option>)}
        </select></label>
        <span role="status">{visible.length} kayıt</span>
        {(alertText || alertState || alertReason) && <button type="button" className="button button--secondary" onClick={() => {
          setAlertText(''); setAlertState(''); setAlertReason('')
        }}>Filtreleri temizle</button>}
      </div>}
      {!!allAlerts.length && !visible.length && <p>Bu filtrelerle eşleşen uyarı yok.</p>}
      {!!visible.length && <ul>{visible.map((item, index) => <li key={item.caseId ?? index}>
        <div><strong>{item.plate}</strong><span>{item.office ?? 'Kayıt eşleşmedi'}{item.archived ? ' · Arşiv'
          : item.lifecycleStatus === 'closed' ? ' · Kapalı' : item.lifecycleStatus === 'open' ? ' · Açık' : ''}</span></div>
        <div>{item.reasons.map(reason => <p key={reason.code} data-level={reason.level}>
          <strong>{reason.title}</strong> {reason.step}
        </p>)}</div>
        <div className="folder-recovery__actions">
          <button className="button button--secondary" type="button" disabled={busy} aria-label={`${item.office ?? item.plate} kaydını incele`} onClick={() => {
            const query = item.office ?? item.plate
            setSearch(query); setArchiveAudit(false); setData(null)
            void run(false, false, undefined, query)
            filters.current?.focus()
          }}>İncele</button>
          {item.caseId && !item.archived && <Link to={'/dosyalar/' + item.caseId}>Dosyayı aç</Link>}
        </div>
      </li>)}</ul>}
    </section>}
    <header className="panel-heading"><div><h2>Klasör Bağlantıları</h2><span>Plaka veya ofis numarasıyla arayın, kayıtlı yolu görün ve gerekirse ofis taraması başlatın.</span></div></header>
    <form ref={filters} tabIndex={-1} aria-label="Klasör bağlantısı ara" className="folder-recovery__filters" onSubmit={event => { event.preventDefault(); void run(false, false) }}>
      <label>Plaka<input value={search} maxLength={32} required disabled={busy} onChange={event => { setSearch(event.target.value); setArchiveAudit(false); setData(null); setNotice(''); setError('') }} placeholder="72ACJ327 veya 2026/863" /></label>
      <button className="button button--primary" type="submit" disabled={busy || !search.trim()}><Search size={16} aria-hidden="true" />{busy && !checking && !decision ? 'Aranıyor…' : 'Bul'}</button>
      <button className="button button--secondary" type="button" disabled={busy} onClick={() => { void run(false, true) }}>Yabancı plaka arşivini denetle</button>
      <label><input type="checkbox" checked={includeRemoved} disabled={busy} onChange={event => { setIncludeRemoved(event.target.checked); setData(null); setNotice(''); setError('') }} />Kaldırılanları da göster</label>
    </form>
    <div className="folder-recovery__scan">
      <div className="folder-recovery__actions">
        <button className="button button--secondary" type="button" disabled={busy || (!archiveAudit && !search.trim())} onClick={() => { void run(true) }}>Kontrol et ve düzelt</button>
        {checking && <button type="button" className="button button--secondary" onClick={() => {
          controller.current?.abort(); controller.current = null; setBusy(false); setChecking(false)
          setNotice('Bekleme durduruldu. Sunucudaki tarama devam edebilir; sonucu Bul ile yenileyin.')
        }}>Kontrol sonucunu beklemeyi bırak</button>}
      </div>
      <p>Tarama tüm ofis klasörlerini kapsar. Bir bağlantı, klasör kimliği doğrulanabildiğinde onarılır.</p>
      {archiveAudit && <p>Otomatik taramanın arşivlediği yabancı plakalar. Kayıtlı kimlik, klasörün hâlâ aynı yerde durduğunu göstermez.</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </div>
    {data?.truncated && !archiveAudit && <p className="folder-recovery__message">İlk 50 kayıt gösteriliyor. Plakayla arayarak listeyi daraltın.</p>}
    {archiveAudit && data?.nextArchiveCursor && <button className="button button--secondary" type="button" disabled={busy}
      onClick={() => { void run(false, true, data.nextArchiveCursor ?? undefined) }}>Sonraki arşiv kayıtlarını göster</button>}
    {data && (data.items.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Plaka</th><th>Dosya No</th><th>Kayıtlı Klasör</th><th>Durum</th><th>İşlemler</th></tr></thead>
      <tbody>{data.items.map(item => <tr key={item.caseId}>
        <td>{item.plate}</td><td>{item.officeNumber}</td><td className="folder-recovery__path">{item.relativePath ?? 'Klasör bağlantısı yok'}</td>
        <td><span className="folder-recovery__status" data-status={item.disposition === 'removed' ? 'removed' : item.status}>{item.disposition === 'removed' ? 'Bottan kaldırılmış' : statusLabels[item.status]}</span>{item.disposition === 'recovery_requested' && item.archived && <p>Geri getirme doğrulaması bekleniyor</p>}</td>
        <td><div className="folder-recovery__actions">
          {!item.archived && <a className="button button--secondary" href={`/dosyalar/${encodeURIComponent(item.caseId)}`}>Dosyayı aç</a>}
          {!item.archived && item.relativePath && window.hasarbotuFolders && <OpenCaseFolderButton caseId={item.caseId} compact />}
          {item.relativePath && <button type="button" className="button button--secondary" disabled={busy} onClick={() => { void copyPath(item.relativePath!) }}><Copy size={15} aria-hidden="true" />Yolu kopyala</button>}
        </div>
        <details><summary>Ayrıntılar ve işlemler · {item.officeNumber}</summary>
          <p>Kayıt: {item.caseId}<br />Depolama alanı: {item.storageRootKey ?? 'Yok'}<br />Klasör kimliği: {item.sourceFolderId ?? 'Yok'}<br />Klasör konumunun son güncellemesi: {item.locationUpdatedAt ? new Date(item.locationUpdatedAt).toLocaleString('tr-TR') : 'Yok'}<br />
            Hasar dosya no: {item.insurerClaimNumber ?? 'Kayıtlı değil'} · Hasar tarihi: {item.lossDate ?? 'Kayıtlı değil'} · {item.caseType === 'casco' ? 'Kasko' : item.caseType === 'traffic' ? 'Trafik' : 'Tür belirtilmemiş'}<br />
            {item.documentCount} belge · {item.noteCount} not · {item.lifecycleStatus === 'closed' ? 'Kapalı dosya' : 'Açık dosya'}{item.archived ? ' · Arşivde' : ''}</p>
          {item.explanation && <p>Son yönetici açıklaması: {item.explanation}</p>}
          {archiveAudit && <p>Kayıtlı kimlik kanıtı: {item.registeredIdentity === 'workspace' ? 'Çalışma klasörü' : item.registeredIdentity === 'pcloud' ? 'pCloud kaynak kimliği' : 'Yok'}</p>}
          {item.archived && <p>Arşivdeki dosya, klasörü doğrulanarak geri getirildikten sonra açılabilir.</p>}
          {item.hasActiveOperations && <p>Devam eden klasör veya fotoğraf işlemi var; kayıt değişiklikleri tamamlanmasını bekler.</p>}
          <div className="folder-recovery__actions">
          {!item.pendingCorrectedPlate && item.disposition !== 'removed' && <>
            <button type="button" className="button button--secondary" disabled={busy || item.hasActiveOperations || !item.relativePath} onClick={() => choose(item, 'dispute')}>Kayıtlı klasörü yeniden doğrula</button>
            <button type="button" className="button button--secondary" disabled={busy || item.hasActiveOperations} onClick={() => choose(item, 'remove')}>Bottan kaldır</button>
          </>}
          {item.archived && !item.pendingCorrectedPlate && <button type="button" className="button button--secondary" disabled={busy || item.hasActiveOperations} onClick={() => choose(item, 'recover')}>{item.disposition === 'removed' ? 'Kaldırmayı geri al' : 'Doğrulayarak geri getir'}</button>}
          {!item.pendingCorrectedPlate && (item.pendingCorrectedPlate !== undefined || item.archived && item.lifecycleStatus === 'open')
            && item.disposition !== 'removed' && item.sourceFolderId && item.locationVersion
            && <button type="button" className="button button--secondary" disabled={busy || item.hasActiveOperations}
              onClick={() => choose(item, 'correct_plate')}>Plakayı düzelt ve klasörü bağla</button>}
          {item.pendingCorrectedPlate && <button type="button" className="button button--secondary" disabled={busy || item.hasActiveOperations}
            onClick={() => choose(item, 'dispute')}>Plaka düzeltme isteğini iptal et</button>}
          </div>
        </details></td>
      </tr>)}</tbody>
    </table></div> : <p className="folder-recovery__message">“{search.trim()}” için kayıt bulunamadı. Plakayı kontrol edin veya kaldırılan kayıtları aramaya dahil edin.</p>)}
    {data && data.items.length > 0 && <p className="folder-recovery__message">Durum son kayıtlı doğrulamayı gösterir. Aynı plakalı kayıtları dosya numarasıyla ayırt edin.</p>}
    {decision && <ModalFrame labelledBy="folder-decision-title" onClose={() => setDecision(null)} busy={busy} role="alertdialog">
      <form onSubmit={event => { event.preventDefault(); void saveDecision() }}>
        <header className="modal-header"><h2 id="folder-decision-title">{decision.item.pendingCorrectedPlate ? 'Plaka düzeltme isteğini iptal et' : decision.action === 'correct_plate' ? 'Plakayı düzelt ve klasörü bağla'
          : decision.action === 'remove' ? 'Kaydı bottan kaldır' : decision.action === 'recover' ? 'Doğrulayarak geri getirme izni ver' : 'Kayıtlı klasörü yeniden doğrula'}</h2></header>
        <div className="modal-body">
          <p><strong>{decision.item.plate} · {decision.item.officeNumber}</strong><br />{decision.item.relativePath ?? 'Klasör bağlantısı yok'}</p>
          <p>{decision.item.pendingCorrectedPlate ? 'Kayıtlı klasör yeniden doğrulanır. pCloud klasörünün adı değiştiyse yeni bir düzeltme isteğiyle devam edebilirsiniz.'
            : decision.action === 'correct_plate' ? (decision.item.pendingCorrectedPlate === undefined
              ? 'Ruhsattaki doğru plakayı girin. Bot klasörün yeni adını ve pCloud kimliğini doğrulayınca dosya kaydını günceller.'
              : 'Ruhsattaki doğru plakayı girin. Bot pCloud klasörünün kimliğini doğrular, gerekirse aynı klasörün adını değiştirir ve dosya kaydını günceller.')
            : decision.action === 'remove' ? 'Yalnız bu kayıt tüm normal bot listelerinden kaldırılır ve tarama ile kendiliğinden geri gelmez. Diskteki klasörler, belgeler, notlar ve denetim geçmişi korunur. Kaldırılanları göstererek geri alabilirsiniz.'
            : decision.action === 'recover' ? 'Kayıt, klasör kimliği doğrulanana kadar arşivde kalır. Ardından Kontrol et ve düzelt işlemini çalıştırın. Kapalı dosyanın iş durumu bu izinle değiştirilmez.'
              : reason === 'missing_folder'
                ? 'Kayıtlı yol yeniden doğrulanır ve taşınmış klasörü bulmak için ofis taraması başlatılır. Bağlantı, klasör kimliği kanıtlandığında onarılır.'
                : 'Bu bağlantıyla klasöre yeni yazma işlemleri doğrulama bekler. Arka planda kayıtlı dizinin varlığı denetlenir; yol veya dosya sahipliği değiştirilmez. Taşınan klasörleri bulmak için ayrıca Kontrol et ve düzelt işlemini kullanın.'}</p>
          {decision.action === 'correct_plate' ? <label>Doğru plaka<input value={correctedPlate} maxLength={32} required disabled={busy}
            onChange={event => setCorrectedPlate(event.target.value)} placeholder="Örn. 01 ABC 123" /></label>
          : <label>Neden<select value={reason} disabled={busy} onChange={event => setReason(event.target.value as FolderManagementDecision['reason'])}>
            <option value="missing_folder">Klasör bulunamıyor / silinmiş</option><option value="duplicate">Mükerrer kayıt</option><option value="wrong_link">Yanlış klasör bağlantısı</option><option value="other">Diğer / geri getirme</option>
          </select></label>}
          <label>Açıklama<textarea value={explanation} minLength={3} maxLength={1000} required disabled={busy} onChange={event => setExplanation(event.target.value)} /></label>
          <label><input type="checkbox" checked={acknowledged} disabled={busy} onChange={event => setAcknowledged(event.target.checked)} />Plaka, dosya numarası ve klasörü karşılaştırdım; yalnız bu kayıt için işlemi onaylıyorum.</label>
          {decisionError && <p role="alert">{decisionError}</p>}
        </div>
        <footer className="modal-footer"><button type="button" className="button button--secondary" disabled={busy} onClick={() => setDecision(null)}>Vazgeç</button><button type="submit" className="button button--primary" disabled={busy || !acknowledged || explanation.trim().length < 3 || decision.action === 'correct_plate' && !correctedPlate.trim()}>{busy ? 'Kaydediliyor…' : 'İşlemi onayla'}</button></footer>
      </form>
    </ModalFrame>}
  </section>
}
