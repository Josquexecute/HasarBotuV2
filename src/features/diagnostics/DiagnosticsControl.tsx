import { ScreenshotPreview } from './ScreenshotPreview'
import { useEffect, useState } from 'react'
import { useLocation } from 'react-router'
import { ModalFrame } from '../../components/ModalFrame'
import { useSession } from '../../app/sessionContext'
import { trackingRequest } from '../tracking/trackingApi'
import type { DesktopUpdatesSurface } from '@hasarbotu/contracts'

type TechnicalEvent = { source: 'api' | 'ipc'; code: string; httpStatus?: number; requestId?: string }
type Snapshot = {
  id: string; proof: string; priorUpdate: string | null; computer: string; os: string; runningVersion: string; installedVersion: string | null
  commit: string | null; uptimeSeconds: number; memoryBytes: number; events: TechnicalEvent[]
}
type Incident = { source: 'manual' | 'renderer' | 'ipc' | 'main'; code: string; frames?: string[] }
type Crash = { id: string; occurredAt: string; source: 'renderer' | 'main'; code: string; frames?: string[]; version: string; commit: string | null }
type Item = { id: string; category: string; state: string; createdAt: string }
type QueueEntry = { id: string; payload: unknown; attempts: number; next: number }

const states: Record<string,string> = { new: 'Yeni', reviewing: 'İnceleniyor', fixed: 'Düzeltildi', verified: 'Doğrulandı', closed: 'Kapatıldı' }
const categories = { workflow: 'İş akışı', connection: 'Bağlantı', update: 'Güncelleme', crash: 'Çökme', other: 'Diğer' }
const desktop = () => window as Window & {
  hasarbotuDiagnostics?: { snapshot(): Promise<Snapshot>; capture(): Promise<string | null>; login(owner: string | null): Promise<Crash | null> }
  hasarbotuUpdates?: DesktopUpdatesSurface
}

function readQueue(key: string): QueueEntry[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(value) ? value.slice(0,20) as QueueEntry[] : []
  } catch { return [] }
}

export function DiagnosticsControl() {
  const { user } = useSession()
  return user ? <Reporter key={user.organizationId + ':' + user.id} owner={user.organizationId + ':' + user.id} /> : null
}

function Reporter({ owner }: { owner: string }) {
  const { pathname } = useLocation()
  const officeScreens = ['dosyalar','kapanan-dosyalar','raporlar-ve-ucretler','mevzuat-ve-ai','bildirimler','yonetim','ayarlar']
  const name = pathname.split('/')[1] ?? ''
  const screen = pathname.startsWith('/dosyalar/') ? 'dosya-detayi' : officeScreens.includes(name) ? name : 'workspace'
  const key = 'hasarbotu-diagnostics:' + owner
  const [open,setOpen] = useState(false)
  const [category,setCategory] = useState<keyof typeof categories>('workflow')
  const [description,setDescription] = useState('')
  const [notice,setNotice] = useState('')
  const [busy,setBusy] = useState(false)
  const [items,setItems] = useState<Item[]>([])
  const [image,setImage] = useState<string>()
  const [approved,setApproved] = useState(false)
  const [capturing,setCapturing] = useState(false)

  function makePayload(incident: Incident, info: Snapshot | undefined, type: string, comment = '') {
    return {
      id: crypto.randomUUID(), clientId: info?.id ?? crypto.randomUUID(), owner,proof: info?.proof, category: type, description: comment,
      technical: {
        version: info?.runningVersion ?? null, commit: info?.commit ?? null,
        occurredAt: new Date().toISOString(), screen, incident, events: info?.events ?? [],
        memoryBytes: info?.memoryBytes ?? null, online: navigator.onLine,
      },
    }
  }

  useEffect(() => {
    let stopped = false
    let running = false
    let updateState: string | null = null
    const bridge = desktop().hasarbotuDiagnostics
    if (bridge) void Promise.all([bridge.login(owner),bridge.snapshot()]).then(([crash,info]) => {
      if (stopped || !crash) return
      const seenKey = key+':last-crash'
      if (localStorage.getItem(seenKey) === crash.id) return
      const payload = {
        ...makePayload({ source: crash.source,code: crash.code },info,'crash'),
        id: crash.id,
        technical: {
          occurredAt: crash.occurredAt,version: crash.version,commit: crash.commit,screen: 'workspace',
          incident: { source: crash.source,code: crash.code,frames: crash.frames },events: [],memoryBytes: null,online: navigator.onLine,
        },
      }
      const queue = readQueue(key)
      if (queue.length >= 20) return
      if (!queue.some(entry => entry.id === crash.id)) localStorage.setItem(key,JSON.stringify([...queue,{ id: crash.id,payload,attempts: 0,next: Date.now() }]))
      localStorage.setItem(seenKey,crash.id)
    }).catch(() => undefined)
    let updateTimer: number | undefined
    const unlisten = desktop().hasarbotuUpdates?.onState(value => {
      if (updateState === value.phase) return
      updateState = value.phase
      if (['error','current','available','installing'].includes(value.phase)) {
        window.clearTimeout(updateTimer)
        updateTimer = window.setTimeout(() => void tick(),500)
      }
    })
    async function tick() {
      if (running || stopped || !navigator.onLine) return
      running = true
      try {
        const info = await desktop().hasarbotuDiagnostics?.snapshot().catch(() => undefined)
        if (stopped) return
        if (info) {
          const { id,proof,priorUpdate,computer,os,runningVersion,installedVersion,commit,uptimeSeconds } = info
          await trackingRequest('diagnostics/heartbeat',{ id,owner,proof,computer,os,runningVersion,installedVersion,commit,uptimeSeconds,updateState: updateState ?? priorUpdate },AbortSignal.timeout(8000)).catch(() => undefined)
        }
        for (const entry of readQueue(key)) {
          if (stopped) break
          if (entry.next > Date.now()) continue
          let retry = false
          try {
            const response = await fetch('/api/v1/diagnostics/reports',{
              method: 'POST', credentials: 'include', signal: AbortSignal.timeout(8000),
              headers: { 'content-type': 'application/json' }, body: JSON.stringify(entry.payload),
            })
            if (response.status === 401 || response.status === 403) break
            retry = response.status === 429 || response.status >= 500
          } catch { retry = true }
          if (stopped) break
          const updated = readQueue(key).filter(item => item.id !== entry.id)
          if (retry && entry.attempts < 5) updated.push({ ...entry, attempts: entry.attempts+1, next: Date.now()+60000*2**entry.attempts })
          localStorage.setItem(key,JSON.stringify(updated))
        }
      } catch {
        // Local storage or transport failure must not affect the workspace.
      } finally { running = false }
    }
    const start = window.setTimeout(() => void tick(),3000)
    const heartbeat = window.setInterval(() => void tick(),60000)
    return () => { stopped = true; window.clearTimeout(start); window.clearInterval(heartbeat); window.clearTimeout(updateTimer); unlisten?.(); void bridge?.login(null).catch(() => undefined) }
    // The crash marker uses a fixed screen and the effect belongs to this account.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[key,owner])

  useEffect(() => {
    let alive = true
    function record(code: string,stack: unknown) {
      const frames = typeof stack === 'string' ? [...stack.matchAll(/\/assets\/([a-zA-Z][a-zA-Z0-9_-]{0,79}\.js:\d{1,8}:\d{1,8})/gu)]
        .slice(0,8).map(match => match[1]!) : []
      void (async () => {
        try {
          const info = await desktop().hasarbotuDiagnostics?.snapshot()
          if (!alive || !info) return
          const payload = makePayload({ source: 'renderer',code,frames },info,'crash')
          const queue = readQueue(key)
          if (queue.some(entry => (entry.payload as typeof payload).technical?.incident?.code === code)) return
          localStorage.setItem(key,JSON.stringify([...queue.slice(-19),{ id: payload.id,payload,attempts: 0,next: Date.now() }]))
        } catch { /* Diagnostics is isolated. */ }
      })()
    }
    const onError = (event: ErrorEvent) => record('uncaught-error',event.error instanceof Error ? event.error.stack : undefined)
    const onRejection = (event: PromiseRejectionEvent) => record('unhandled-rejection',event.reason instanceof Error ? event.reason.stack : undefined)
    window.addEventListener('error',onError)
    window.addEventListener('unhandledrejection',onRejection)
    return () => {
      alive = false
      window.removeEventListener('error',onError)
      window.removeEventListener('unhandledrejection',onRejection)
    }
    // The effect tracks the sanitized screen and current account.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[key,screen])

  const refresh = () => void trackingRequest('diagnostics/reports').then(value => setItems((value as { items: Item[] }).items)).catch(() => setNotice('Bildirim geçmişi alınamadı.'))
  async function capture() {
    setCapturing(true)
    setApproved(false)
    setImage(undefined)
    try {
      // Paint the workspace without the report dialog before capturing the application window.
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      const result = await desktop().hasarbotuDiagnostics?.capture()
      if (result) setImage(result)
      else setNotice('Ekran görüntüsü alınamadı.')
    } catch { setNotice('Ekran görüntüsü alınamadı.') }
    finally { setCapturing(false) }
  }
  async function send() {
    setBusy(true)
    let payload: ReturnType<typeof makePayload> | undefined
    try {
      const info = await desktop().hasarbotuDiagnostics?.snapshot().catch(() => undefined)
      payload = makePayload({ source: 'manual',code: 'user-report' },info,category,description)
      const response = await fetch('/api/v1/diagnostics/reports',{
        method: 'POST', credentials: 'include', signal: AbortSignal.timeout(8000),
        headers: { 'content-type': 'application/json' },body: JSON.stringify({ ...payload,...(image && approved ? { screenshot: image,screenshotApproved: true } : {}) }),
      })
      if (response.status === 429 || response.status >= 500) throw new Error('retry')
      if (!response.ok) { setNotice('Bildirim kabul edilmedi.'); return }
      const result = await response.json() as { screenshotSaved?: boolean }
      setNotice('Takip numarası ' + payload.id + (image && approved && !result.screenshotSaved ? ' · Ekran görüntüsü depolanamadı.' : ''))
      setImage(undefined);setApproved(false)
      setDescription('')
      refresh()
    } catch {
      try {
        if (image && approved) { setNotice('Bağlantı kurulamadı. Ekran görüntüsünü yeniden gönderin.'); return }
        if (!payload) throw new Error('missing payload')
        if (description.trim()) {
          setNotice('Bağlantı kurulamadı. Açıklamanız saklanmadı. Bağlantı geldiğinde yeniden gönderin.')
          return
        }
        const queue = readQueue(key)
        if (queue.length >= 20) throw new Error('queue full')
        localStorage.setItem(key,JSON.stringify([...queue,{ id: payload.id,payload: { ...payload,description: undefined },attempts: 0,next: Date.now()+60000 }]))
        setNotice('Gönderim kuyruğunda. Takip numarası ' + payload.id)
      } catch { setNotice('Bildirim gönderilemedi veya kuyruğa alınamadı.') }
    } finally { setBusy(false) }
  }

  return <>
    <button className="button button--secondary" type="button" onClick={() => { setOpen(true); refresh() }}>Hata Bildir</button>
    {open && !capturing && <ModalFrame className="modal-panel" labelledBy="diagnostics-title" busy={busy} onClose={() => { setOpen(false);setImage(undefined);setApproved(false) }}>
      <h2 id="diagnostics-title">Hata Bildir</h2>
      <label>Sorun türü <select value={category} onChange={event => setCategory(event.target.value as typeof category)}>
        {Object.entries(categories).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>Açıklama (isteğe bağlı)<textarea maxLength={1000} value={description} onChange={event => setDescription(event.target.value)} /></label>
      <p>Açıklamaya müşteri bilgisi, parola veya dosya içeriği eklemeyin.</p>
      {desktop().hasarbotuDiagnostics && <button className="button button--secondary" disabled={busy} onClick={() => void capture()}>Ekran görüntüsü al</button>}
      {image && <div>
        <p>Hassas alanları kapatmak için önizlemede üzerlerini sürükleyerek işaretleyin.</p>
        <ScreenshotPreview png={image} onEdit={value => { setImage(value);setApproved(false) }} />
        <label><input type="checkbox" checked={approved} onChange={event => setApproved(event.target.checked)} /> Önizlemeyi kontrol ettim ve bu görüntünün gönderilmesini onaylıyorum.</label>
        <button className="button button--secondary" onClick={() => { setImage(undefined);setApproved(false) }}>Görüntüyü kaldır</button>
      </div>}
      <button className="button button--primary" disabled={busy || Boolean(image && !approved)} onClick={() => void send()}>Teknik raporu gönder</button>
      {notice && <p role="status">{notice}</p>}
      <h3>Bildirimlerim</h3>
      <ul>{items.map(item => <li key={item.id}>{item.id} · {states[item.state] ?? item.state} · {new Date(item.createdAt).toLocaleString('tr-TR')}</li>)}</ul>
    </ModalFrame>}
  </>
}
