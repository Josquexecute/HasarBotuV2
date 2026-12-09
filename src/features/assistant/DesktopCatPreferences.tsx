import { useEffect, useState } from 'react'
import {
  DESKTOP_CAT_COATS, DESKTOP_CAT_COAT_LABELS, type AssistantAppearance,
  type DesktopCatColors, type DesktopCatSettings,
} from '@hasarbotu/contracts/assistant-appearance'
import { AssistantCharacterPreview } from './AssistantCharacterPreview'

type DesktopCatWindow = Window & { hasarbotuDesktopCat?: {
  get(): Promise<DesktopCatSettings | null>
  set(value: DesktopCatSettings): Promise<boolean>
} }

const colorFields = { fur: 'Tüy', eyes: 'Göz', keyboard: 'Klavye', mouse: 'Fare' } as const
const defaultColors: DesktopCatColors = { fur: '#8597ac', eyes: '#dcb967', keyboard: '#70edff', mouse: '#ff61bf' }

export function DesktopCatPreferences({ appearance }: { appearance: AssistantAppearance }) {
  const api = (window as DesktopCatWindow).hasarbotuDesktopCat
  const [settings, setSettings] = useState<DesktopCatSettings | null>(null)
  const [name, setName] = useState('')
  const [colors, setColors] = useState(defaultColors)
  const [customizing, setCustomizing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let active = true
    void api?.get().then(value => {
      if (!active || !value) return
      setSettings(value)
      const palette = value.palettes.find(item => item.name === value.palette)
      if (palette) { setName(palette.name); setColors(palette.colors) }
    }).catch(() => { if (active) setNotice('Masaüstü ayarları okunamadı.') })
    return () => { active = false }
  }, [api])
  if (!api) return null
  if (!settings) return notice ? <p role="status">{notice}</p> : null
  const activePalette = settings.palettes.find(item => item.name === settings.palette)
  const paletteName = name.trim()
  const update = (value: Partial<DesktopCatSettings>) => setSettings({ ...settings, ...value })
  const save = async (next: DesktopCatSettings) => {
    setSaving(true)
    setNotice('')
    try {
      if (!await api.set(next)) throw new Error('Desktop Cat preferences rejected')
      setSettings(next)
      setCustomizing(false)
      setNotice('Bu bilgisayar için kaydedildi.')
    } catch {
      setNotice('Masaüstü ayarları kaydedilemedi.')
    } finally {
      setSaving(false)
    }
  }
  return <details className="assistant-cat-desktop">
    <summary>Kedi masaüstü ayarları</summary>
    <fieldset disabled={saving}>
      <legend>Bu bilgisayardaki görünüm</legend>
      <label>Masaüstü tüy deseni <select value={settings.coat ?? ''} onChange={event => update({ coat: (event.target.value || null) as DesktopCatSettings['coat'] })}>
        <option value="">Hesaptaki desen</option>
        {DESKTOP_CAT_COATS.map(coat => <option key={coat} value={coat}>{DESKTOP_CAT_COAT_LABELS[coat]}</option>)}
      </select></label>
      <label>Renk paleti <select value={settings.palette ?? ''} onChange={event => {
        const palette = settings.palettes.find(item => item.name === event.target.value)
        update({ palette: palette?.name ?? null })
        setName(palette?.name ?? '')
        setColors(palette?.colors ?? defaultColors)
        setCustomizing(false)
      }}>
        <option value="">Desenin renkleri ve RGB</option>
        {settings.palettes.map(palette => <option key={palette.name} value={palette.name}>{palette.name}</option>)}
      </select></label>
      <label className="assistant-appearance-motion"><span>Mini boyut</span><input type="checkbox" checked={settings.mini} onChange={event => update({ mini: event.target.checked })} /></label>
      <label>Opaklık %{settings.opacity}<input type="range" min="25" max="100" value={settings.opacity} onChange={event => update({ opacity: Number(event.target.value) })} /></label>
      <label className="assistant-appearance-motion"><span>Yayın için yeşil fon</span><input type="checkbox" checked={settings.greenScreen} onChange={event => update({ greenScreen: event.target.checked })} /></label>
      <label className="assistant-appearance-motion"><span>Kediyi ekran paylaşımında gizle</span><input type="checkbox" checked={settings.hideFromCapture} onChange={event => update({ hideFromCapture: event.target.checked })} /></label>
      <small>Windows’un pencere gizlemeyi destekleyen ekran yakalama yöntemlerinde çalışır.</small>
      <small>Ctrl+Alt+L veya sistem tepsisindeki Kedi menüsü ile tıklamaları arka pencereye geçirebilirsiniz.</small>
      <button type="button" onClick={() => { void save(settings) }}>Masaüstü ayarlarını kaydet</button>
    </fieldset>
    <fieldset disabled={saving}>
      <legend>Palet oluştur</legend>
      <label>Palet adı <input type="text" maxLength={32} value={name} onChange={event => setName(event.target.value)} /></label>
      <div className="assistant-cat-colors">
        {(Object.keys(colorFields) as (keyof DesktopCatColors)[]).map(key => <label key={key}>{colorFields[key]}
          <input type="color" value={colors[key]} onChange={event => {
            setColors({ ...colors, [key]: event.target.value })
            setCustomizing(true)
          }} />
        </label>)}
      </div>
      <button type="button" disabled={!paletteName || (settings.palettes.length >= 16 && !settings.palettes.some(item => item.name === paletteName))}
        onClick={() => { void save({ ...settings, palette: paletteName, palettes: [
          ...settings.palettes.filter(item => item.name !== paletteName), { name: paletteName, colors },
        ] }) }}>Paleti kaydet</button>
      {activePalette && <button type="button" onClick={() => {
        void save({ ...settings, palette: null, palettes: settings.palettes.filter(item => item.name !== activePalette.name) })
      }}>Seçili paleti sil</button>}
    </fieldset>
    <div className="assistant-cat-preview" style={{ background: settings.greenScreen ? '#00ff00' : undefined }}>
      <div style={{ opacity: settings.opacity / 100, transform: settings.mini ? 'scale(.75)' : undefined }}>
        <AssistantCharacterPreview appearance={appearance} coat={settings.coat} colors={customizing ? colors : activePalette?.colors} />
      </div>
    </div>
    {notice && <small role="status">{notice}</small>}
  </details>
}
