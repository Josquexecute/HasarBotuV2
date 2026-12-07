import { useEffect, useState } from 'react'
import { trackingRequest } from '../tracking/trackingApi'

const base = 'administration/diagnostics/'
const panels = { clients: 'İstemciler', reports: 'Hata Merkezi', health: 'Sunucu Sağlığı' }
const states = { new: 'Yeni', reviewing: 'İnceleniyor', fixed: 'Düzeltildi', verified: 'Doğrulandı', closed: 'Kapatıldı' }
type State = keyof typeof states
type Client = {
  id: string; snapshot: { computer: string; runningVersion: string; installedVersion: string | null; commit: string | null; uptimeSeconds: number; os: string; updateState: string | null }
  username: string | null; online: boolean; firstSeen: string; lastSeen: string; reportCount: number; updateHistory: { at: string; state: string; version: string }[]
}
type Report = {
  id: string; clientId: string; state: State; revision: number; severity: string; category: string; fingerprint: string
  version: string | null; occurrences: number; fixCommit: string | null; fixVersion: string | null
}
type ReportDetail = Omit<Report,'occurrences' | 'version'> & { description: string; technical: object; hasScreenshot: boolean }
type Capacity = { totalBytes: number; freeBytes: number }
type Health = { api: string; node: string; postgres: string | null; ram: Capacity; cpuPercent: number | null; disk: Capacity | null; fileAgent: string | null; windowsServices: { name: string; state: string }[] | null; pCloud: { checkedAt: string } | null; backups: { verifiedAt: string } | null; dailyBackup: { lastRun: string; lastResult: number } | null }
const unknown = 'Bilinmiyor'
const formatDate = (date: string) => new Date(date).toLocaleString('tr-TR')

function older(version: string, latest: string) {
  const left = version.split('.').map(Number), right = latest.split('.').map(Number)
  const position = left.findIndex((part,index) => part !== right[index])
  return position >= 0 && left[position]! < right[position]!
}

function download(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content],{ type }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url),1000)
}

function ReportEditor({ item,onSaved }: { item: Report; onSaved(): void }) {
  const [detail,setDetail] = useState<ReportDetail>()
  const [state,setState] = useState(item.state)
  const [fixCommit,setCommit] = useState(item.fixCommit ?? '')
  const [fixVersion,setVersion] = useState(item.fixVersion ?? '')
  const [error,setError] = useState('')
  const [busy,setBusy] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void trackingRequest(base+'reports/'+item.id,undefined,controller.signal).then(data => setDetail(data as ReportDetail))
      .catch(() => { if (!controller.signal.aborted) setError('Bildirim ayrıntısı alınamadı.') })
    return () => controller.abort()
  },[item.id])
  async function save() {
    setBusy(true); setError('')
    try {
      await trackingRequest(base+'reports/'+item.id,{ expectedRevision: item.revision,state,fixCommit: fixCommit || null,fixVersion: fixVersion || null })
      onSaved()
    } catch (problem) { setError(problem instanceof Error ? problem.message : 'Kaydedilemedi.') }
    finally { setBusy(false) }
  }
  async function exportPackage(format: 'json' | 'md',group = false) {
    if (!detail) return
    setError('')
    try {
      const { id,fingerprint,category,severity } = detail
      const packet = await trackingRequest(base+'reports/'+id+'/codex?group='+(group ? 'yes' : 'no')) as { reports: object[] }
      download('hasarbotu-'+id+(group ? '-grup' : '')+'.'+format,format === 'json' ? JSON.stringify(packet,null,2)
        : '# HasarBotu hata incelemesi\n\n- Takip numarası `'+id+'`\n- İmza `'+fingerprint+'`\n- Sorun türü '+category+'\n- Önem '+severity+'\n- Kayıt sayısı '+packet.reports.length+'\n\nTeknik kayıtlar için aynı takip numaralı JSON dosyasına bakın.\n',
      format === 'json' ? 'application/json' : 'text/markdown')
    } catch { setError('Codex paketi oluşturulamadı.') }
  }
  return <section className="office-table-panel">
    <h3>{item.id}</h3>
    {detail && <><p>{detail.description || 'Kullanıcı açıklaması yok.'}</p><pre className="table-scroll">{JSON.stringify(detail.technical,null,2)}</pre>{detail.hasScreenshot && <details><summary>Ekran görüntüsü</summary><img loading="lazy" src={'/api/v1/'+base+'reports/'+item.id+'/screenshot'} alt="Kullanıcının onayladığı ekran görüntüsü" /></details>}</>}
    <form onSubmit={event => { event.preventDefault(); void save() }}>
      <label>Durum <select value={state} onChange={event => setState(event.target.value as State)}>{Object.entries(states).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>Düzeltme commit’i <input value={fixCommit} pattern="[a-f0-9]{40}" maxLength={40} onChange={event => setCommit(event.target.value)} /></label>
      <label>Yayın sürümü <input value={fixVersion} maxLength={20} onChange={event => setVersion(event.target.value)} /></label>
      <button className="button button--primary" disabled={busy}>Kaydet</button>
    </form>
    {detail && <div className="tracking-actions"><button className="button button--secondary" onClick={() => void exportPackage('json')}>Codex JSON</button><button className="button button--secondary" onClick={() => void exportPackage('md')}>Codex Markdown</button><button className="button button--secondary" onClick={() => void exportPackage('json',true)}>Grup JSON</button><button className="button button--secondary" onClick={() => void exportPackage('md',true)}>Grup Markdown</button></div>}
    {error && <p role="alert">{error}</p>}
  </section>
}

export function SystemManagement() {
  const [panel,setPanel] = useState<keyof typeof panels>('clients')
  const [clients,setClients] = useState<Client[]>([])
  const [reports,setReports] = useState<Report[]>([])
  const [health,setHealth] = useState<Health>()
  const [latest,setLatest] = useState<string>()
  const [query,setQuery] = useState('')
  const [filter,setFilter] = useState({})
  const [state,setState] = useState('')
  const [severity,setSeverity] = useState('')
  const [clientFilter,setClientFilter] = useState<string>()
  const [selected,setSelected] = useState<Report>()
  const [revision,setRevision] = useState(0)
  const [notice,setNotice] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams(filter)
    const signal = controller.signal
    void trackingRequest(base+panel+(panel === 'reports' && params.size ? '?'+params : ''),undefined,signal).then(result => {
      if (signal.aborted) return
      if (panel === 'clients') setClients((result as { items: Client[] }).items)
      if (panel === 'reports') setReports((result as { items: Report[] }).items)
      if (panel === 'health') setHealth(result as Health)
      setNotice('')
    }).catch(() => { if (!signal.aborted) setNotice('Sistem yönetimi verileri alınamadı.') })
    if (panel === 'clients') void trackingRequest(base+'stable-version',undefined,signal).then(result => {
      if (!signal.aborted) setLatest((result as { version: string | null }).version ?? undefined)
    }).catch(() => { if (!signal.aborted) setLatest(undefined) })
    return () => controller.abort()
  },[panel,revision,filter])
  return <section className="office-table-panel">
    <header className="panel-heading"><h2>Sistem Yönetimi</h2><button className="button button--secondary" onClick={() => setRevision(value => value+1)}>Yenile</button></header>
    <nav className="workspace-tabs" aria-label="Sistem yönetimi bölümleri">{Object.entries(panels).map(([key,label]) => <button key={key} className={key === panel ? 'is-active' : ''} aria-current={key === panel ? 'true' : undefined} onClick={() => { setPanel(key as keyof typeof panels);setSelected(undefined);setClientFilter(undefined);setFilter({}) }}>{label}</button>)}</nav>
    {notice && <p role="alert">{notice}</p>}
    {panel === 'clients' && <><p>Güncel kararlı sürüm {latest ?? unknown}</p><div className="table-scroll"><table className="data-table">
      <thead><tr>{['Bilgisayar','Kullanıcı','Sürüm','Bağlantı','Son görülme','Güncelleme','Hata'].map(label => <th key={label}>{label}</th>)}</tr></thead>
      <tbody>{clients.map(c => <tr key={c.id}><td>{c.snapshot.computer} · {c.snapshot.os}</td><td>{c.username ?? unknown}</td><td><details><summary>{c.snapshot.runningVersion}{latest && older(c.snapshot.runningVersion,latest) ? ' · Eski sürüm' : ''}</summary>
        <p>Kurulu sürüm {c.snapshot.installedVersion ?? unknown}</p><p>Commit <code>{c.snapshot.commit ?? unknown}</code></p>
        <p>İlk görülme {formatDate(c.firstSeen)}</p><p>Son ölçümde çalışma süresi {Math.floor(c.snapshot.uptimeSeconds/60)} dk</p></details></td><td>{c.online ? 'Çevrimiçi' : 'Çevrimdışı'}</td><td>{formatDate(c.lastSeen)}</td><td><details><summary>{c.snapshot.updateState ?? unknown}</summary><ul>{c.updateHistory.map(entry => <li key={entry.at}>{formatDate(entry.at)} · {entry.version} · {entry.state}</li>)}</ul></details></td><td><button className="button button--secondary" aria-label={c.snapshot.computer+' hata bildirimlerini aç'} onClick={() => { setPanel('reports');setClientFilter(c.id);setFilter({ clientId: c.id });setSelected(undefined) }}>{c.reportCount}</button></td></tr>)}</tbody>
    </table></div></>}
    {panel === 'reports' && <>
      <form className="tracking-actions system-report-filters" onSubmit={event => { event.preventDefault();setFilter({ q: query,...(clientFilter ? { clientId: clientFilter } : {}),...(state ? { state } : {}),...(severity ? { severity } : {}) });setSelected(undefined) }}>
        {clientFilter && <button type="button" className="button button--secondary" onClick={() => { setFilter({});setClientFilter(undefined) }}>Cihaz filtresini kaldır</button>}
        <label className="settings-field"><span>Ara</span><input value={query} maxLength={100} onChange={event => setQuery(event.target.value)} /></label>
        <label className="settings-field"><span>Durum</span><select value={state} onChange={event => setState(event.target.value)}><option value="">Tümü</option>{Object.entries(states).map(([key,value]) => <option key={key} value={key}>{value}</option>)}</select></label>
        <label className="settings-field"><span>Önem</span><select value={severity} onChange={event => setSeverity(event.target.value)}><option value="">Tümü</option><option value="normal">Normal</option><option value="critical">Kritik</option></select></label>
        <button className="button button--primary">Filtrele</button>
      </form>
      <div className="table-scroll"><table className="data-table"><thead><tr>{['Takip numarası','Durum','Önem','Sürüm','Cihaz','Tekrar'].map(label => <th key={label}>{label}</th>)}</tr></thead><tbody>{reports.map(item => <tr key={item.id}>
        <td><button className="button button--secondary" onClick={() => setSelected(item)}>{item.id}</button></td><td>{states[item.state]}</td><td>{item.severity === 'critical' ? 'Kritik' : 'Normal'}</td><td>{item.version ?? unknown}</td><td>{item.clientId}</td><td>{item.occurrences}</td>
      </tr>)}</tbody></table></div>
      {selected && <ReportEditor key={selected.id} item={selected} onSaved={() => { setSelected(undefined);setRevision(value => value+1) }} />}
    </>}
    {panel === 'health' && <dl className="system-health">{Object.entries({
      API: health?.api === 'ok' ? 'Erişilebilir' : unknown, PostgreSQL: health?.postgres ?? unknown, 'Node.js': health?.node ?? unknown,
      RAM: health ? Math.round(health.ram.freeBytes/1048576)+' / '+Math.round(health.ram.totalBytes/1048576)+' MiB boş' : unknown,
      CPU: health?.cpuPercent != null ? '%' + health.cpuPercent : unknown,
      Disk: health?.disk ? Math.round(health.disk.freeBytes/1073741824)+' / '+Math.round(health.disk.totalBytes/1073741824)+' GiB boş' : unknown,
      'File Agent son bağlantı': health?.fileAgent ? formatDate(health.fileAgent) : unknown, 'Windows servisleri': health?.windowsServices?.length ? health.windowsServices.map(service => service.name+' '+service.state).join(' · ') : unknown, 'pCloud kök okuması': health?.pCloud ? 'Başarılı · '+formatDate(health.pCloud.checkedAt) : unknown,
      'Günlük yedek görevi': health?.dailyBackup ? formatDate(health.dailyBackup.lastRun)+' · Windows sonuç kodu '+health.dailyBackup.lastResult : unknown,
      'Son yedek geri yükleme doğrulaması': health?.backups ? formatDate(health.backups.verifiedAt) : unknown,
    }).map(([name,value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>}
  </section>
}
