import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ASSISTANT_APPEARANCE } from '@hasarbotu/contracts'
import { DEFAULT_DESKTOP_CAT_SETTINGS } from '@hasarbotu/contracts/assistant-appearance'
import { SessionContext, type SessionContextValue } from '../../app/sessionContext'
import type { AssistantAppearancePort } from '../../data/assistantAppearancePort'
import { AssistantAppearanceProvider } from './AssistantAppearanceProvider'
import { useAssistantAppearance } from './assistantAppearanceContext'
import { AssistantAppearanceEditor, AssistantAppearanceSettings } from './AssistantAppearanceEditor'
import type { AppearanceWindow } from './useAssistantAppearance'
import { contrastInk } from './appearance'
import * as imageInput from './customImage'

const session = (id: string): SessionContextValue => ({ mode: 'api', status: 'authenticated', user: { id, displayName: id, email: `${id}@example.test`, roles: ['read_only'], organizationId: 'org' },
  notice: null, login: vi.fn(), logout: vi.fn(), reportUnauthorized: vi.fn() })
// Real Canvas pixels are covered by the Electron harness; jsdom has no renderer.
beforeEach(() => { vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null) })
function Probe() {
  const model = useAssistantAppearance()
  return <><span data-testid="accent">{model.appearance.accentColor}</span><span>{model.status}</span><button onClick={() => { void model.save({ ...model.appearance, accentColor: '#15803d' }) }}>Save</button></>
}
describe('Touch appearance', () => {
  it('keeps the desktop Cat while the reopened main window resolves the session and appearance', async () => {
    const cat = { ...DEFAULT_ASSISTANT_APPEARANCE, character: 'cat' as const, catCoat: 'blue-gray' as const }
    type LoadedAppearance = { userId: string; version: number; appearance: typeof cat }
    let finishLoad!: (result: LoadedAppearance) => void
    const port = { load: vi.fn(() => new Promise<LoadedAppearance>(resolve => { finishLoad = resolve })), save: vi.fn() }
    const native = { set: vi.fn().mockResolvedValue(true), onReady: vi.fn(() => () => {}) }
    const authenticated = session('account-a')
    const wrapper = (value: SessionContextValue) => <SessionContext.Provider value={value}>
      <AssistantAppearanceProvider port={port}><Probe /></AssistantAppearanceProvider>
    </SessionContext.Provider>
    vi.stubGlobal('hasarbotuAppearance', native)
    try {
      const view = render(wrapper({ ...authenticated, status: 'bootstrapping', user: null }))
      expect(native.set).not.toHaveBeenCalled()
      view.rerender(wrapper(authenticated))
      expect(port.load).toHaveBeenCalled()
      expect(native.set).not.toHaveBeenCalled()
      await act(async () => finishLoad({ userId: 'account-a', version: 1, appearance: cat }))
      expect(native.set).toHaveBeenCalledExactlyOnceWith(cat)
      view.rerender(wrapper({ ...authenticated, status: 'anonymous', user: null }))
      expect(native.set).toHaveBeenLastCalledWith(DEFAULT_ASSISTANT_APPEARANCE)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('saves a named Cat palette and desktop presentation from the form', async () => {
    const save = vi.fn().mockResolvedValue(true)
    vi.stubGlobal('hasarbotuDesktopCat', { get: vi.fn().mockResolvedValue(DEFAULT_DESKTOP_CAT_SETTINGS), set: save })
    try {
      render(<AssistantAppearanceEditor appearance={{ ...DEFAULT_ASSISTANT_APPEARANCE, character: 'cat' }}
        systemDark={false} onSave={vi.fn()} onReload={vi.fn()} />)
      await userEvent.click(await screen.findByText('Kedi masaüstü ayarları'))
      const coat = screen.getByLabelText('Masaüstü tüy deseni')
      expect(coat.querySelectorAll('option[value]:not([value=""])')).toHaveLength(15)
      await userEvent.selectOptions(coat, 'siamese')
      await userEvent.click(screen.getByRole('checkbox', { name: 'Mini boyut' }))
      await userEvent.click(screen.getByRole('checkbox', { name: 'Yayın için yeşil fon' }))
      await userEvent.click(screen.getByRole('checkbox', { name: 'Kediyi ekran paylaşımında gizle' }))
      fireEvent.change(screen.getByRole('slider'), { target: { value: '65' } })
      await userEvent.type(screen.getByLabelText('Palet adı'), 'Akşam')
      fireEvent.change(screen.getByLabelText('Klavye'), { target: { value: '#aabbcc' } })
      await userEvent.click(screen.getByRole('button', { name: 'Paleti kaydet' }))
      expect(save).toHaveBeenCalledWith(expect.objectContaining({
        coat: 'siamese', mini: true, opacity: 65, greenScreen: true, hideFromCapture: true, palette: 'Akşam',
        palettes: [{ name: 'Akşam', colors: expect.objectContaining({ keyboard: '#aabbcc' }) }],
      }))
      expect(await screen.findByText('Bu bilgisayar için kaydedildi.')).toBeInTheDocument()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('defaults old preferences to Touch and previews and saves all six choices for Kedi', async () => {
    const onPreview = vi.fn(), onSave = vi.fn(async value => value)
    render(<AssistantAppearanceEditor appearance={DEFAULT_ASSISTANT_APPEARANCE} systemDark={false} onSave={onSave} onReload={vi.fn()} onPreview={onPreview} />)
    const character = screen.getByLabelText('Karakter')
    expect(character).toHaveValue('touch')
    fireEvent.change(character, { target: { value: 'cat' } })
    const coat = screen.getByLabelText('Tüy deseni')
    expect(coat).toHaveValue('tuxedo')
    expect([...screen.getAllByRole('option')].filter(option => option.parentElement === coat).map(option => option.textContent))
      .toEqual(['Siyah-beyaz', 'Turuncu tekir', 'Kahverengi tekir', 'Üç renkli', 'Beyaz', 'Mavi-gri'])
    fireEvent.change(coat, { target: { value: 'blue-gray' } })
    expect(screen.getByRole('img', { name: 'Kedi tüy deseni önizlemesi' })).toBeInTheDocument()
    expect(onPreview).toHaveBeenLastCalledWith({ ...DEFAULT_ASSISTANT_APPEARANCE, character: 'cat', catCoat: 'blue-gray' })
    await userEvent.click(screen.getByRole('button', { name: 'Görünümü Kaydet' }))
    expect(onSave).toHaveBeenLastCalledWith({ ...DEFAULT_ASSISTANT_APPEARANCE, character: 'cat', catCoat: 'blue-gray' })
    fireEvent.change(character, { target: { value: 'touch' } })
    fireEvent.change(character, { target: { value: 'cat' } })
    expect(screen.getByLabelText('Tüy deseni')).toHaveValue('blue-gray')
  })
  it('previews eye colors on native Touch immediately, persists and reloads after remount', async () => {
    let saved = { ...DEFAULT_ASSISTANT_APPEARANCE, customImage: 'data:image/png;base64,aGVsbG8=' }
    const initial = saved
    const port = {
      load: vi.fn(async () => ({ userId: 'account-a', version: 1, appearance: saved })),
      save: vi.fn(async (_id, _version, next) => { saved = next; return { userId: 'account-a', version: 2, appearance: next } }),
    }
    const native = { set: vi.fn().mockResolvedValue(true), onReady: vi.fn(() => () => {}) }
    const target = window as AppearanceWindow
    target.hasarbotuAppearance = native
    const wrapper = (id = 'account-a') => <SessionContext.Provider value={session(id)}><AssistantAppearanceProvider port={port}><AssistantAppearanceSettings /></AssistantAppearanceProvider></SessionContext.Provider>
    try {
      const view = render(wrapper())
      fireEvent.change(await screen.findByLabelText('Göz Rengi'), { target: { value: '#22cc88' } })
      await waitFor(() => expect(native.set).toHaveBeenLastCalledWith({ ...initial, eyeColor: '#22cc88' }))
      expect(port.save).not.toHaveBeenCalled()
      await userEvent.click(screen.getByRole('button', { name: 'Görünümü Kaydet' }))
      expect(port.save).toHaveBeenCalledWith('account-a', 1, { ...initial, eyeColor: '#22cc88' })
      view.unmount()
      const reopened = render(wrapper())
      expect(await screen.findByLabelText('Göz Rengi')).toHaveValue('#22cc88')
      fireEvent.change(screen.getByLabelText('Göz Rengi'), { target: { value: '#ff0000' } })
      reopened.rerender(wrapper('account-b'))
      await waitFor(() => expect(native.set).toHaveBeenLastCalledWith(DEFAULT_ASSISTANT_APPEARANCE))
      reopened.unmount()
    } finally { delete target.hasarbotuAppearance }
  })
  it('reverts an unsaved native preview on leaving settings and allows automatic eyes', async () => {
    const onPreview = vi.fn(), onSave = vi.fn(async value => value)
    const view = render(<AssistantAppearanceEditor appearance={{ ...DEFAULT_ASSISTANT_APPEARANCE, eyeColor: '#ffffff' }} systemDark={false} onSave={onSave} onReload={vi.fn()} onPreview={onPreview} />)
    await userEvent.click(screen.getByRole('button', { name: 'Otomatik göz rengi' }))
    expect(onPreview).toHaveBeenLastCalledWith({ ...DEFAULT_ASSISTANT_APPEARANCE, eyeColor: null })
    await userEvent.click(screen.getByRole('button', { name: 'Görünümü Kaydet' }))
    expect(onSave).toHaveBeenCalledWith({ ...DEFAULT_ASSISTANT_APPEARANCE, eyeColor: null })
    view.unmount()
    expect(onPreview).toHaveBeenLastCalledWith(null)
  })
  it('keeps the selected cat and reports a save that loses the character fields', async () => {
    const port = {
      load: vi.fn().mockResolvedValue({ userId: 'account-a', version: 0, appearance: DEFAULT_ASSISTANT_APPEARANCE }),
      save: vi.fn().mockResolvedValue({ userId: 'account-a', version: 1, appearance: DEFAULT_ASSISTANT_APPEARANCE }),
    }
    render(<SessionContext.Provider value={session('account-a')}><AssistantAppearanceProvider port={port}>
      <AssistantAppearanceSettings />
    </AssistantAppearanceProvider></SessionContext.Provider>)
    fireEvent.change(await screen.findByLabelText('Karakter'), { target: { value: 'cat' } })
    await userEvent.click(screen.getByRole('button', { name: 'Görünümü Kaydet' }))
    expect(await screen.findByText('Sunucu Kedi seçimini doğrulamadı. Seçiminiz önizlemede duruyor.')).toBeInTheDocument()
    expect(screen.getByLabelText('Karakter')).toHaveValue('cat')
    expect(screen.queryByText('Kedi görünümünüz hesabınıza kaydedildi.')).not.toBeInTheDocument()
  })
  it('preserves color changes made while an uploaded image is being prepared', async () => {
    const customImage = 'data:image/png;base64,aGVsbG8='
    let complete!: (value: string) => void
    const prepare = vi.spyOn(imageInput, 'prepareAssistantImage').mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
    const onSave = vi.fn(async value => value)
    try {
      render(<AssistantAppearanceEditor appearance={DEFAULT_ASSISTANT_APPEARANCE} systemDark={false} onSave={onSave} onReload={vi.fn()} />)
      await userEvent.upload(screen.getByLabelText('Görsel seç / değiştir'), new File(['image'], 'touch.png', { type: 'image/png' }))
      fireEvent.change(screen.getByLabelText('Vurgu rengi'), { target: { value: '#334455' } })
      await act(async () => { complete(customImage) })
      await userEvent.click(screen.getByRole('button', { name: 'Görünümü Kaydet' }))
      expect(onSave).toHaveBeenLastCalledWith({ ...DEFAULT_ASSISTANT_APPEARANCE, accentColor: '#334455', customImage })
    } finally { prepare.mockRestore() }
  })
  it('previews a personal image, saves it only on request and restores the default character', async () => {
    const customImage = 'data:image/png;base64,aGVsbG8='
    const prepare = vi.spyOn(imageInput, 'prepareAssistantImage').mockResolvedValue(customImage)
    const onSave = vi.fn(async value => value)
    render(<AssistantAppearanceEditor appearance={DEFAULT_ASSISTANT_APPEARANCE} systemDark={false} onSave={onSave} onReload={vi.fn()} />)
    const file = new File(['image'], 'character.webp', { type: 'image/webp' })
    await userEvent.upload(screen.getByLabelText('Görsel seç / değiştir'), file)
    expect(await screen.findByRole('img', { name: 'Touch kaplama önizlemesi' })).toHaveAttribute('width', '120')
    expect(screen.getByLabelText('Ölçek')).toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Görünümü Kaydet' }))
    expect(onSave).toHaveBeenLastCalledWith({ ...DEFAULT_ASSISTANT_APPEARANCE, customImage })
    await userEvent.click(screen.getByRole('button', { name: "Varsayılan Touch'a dön" }))
    expect(screen.queryByLabelText('Ölçek')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Görünümü Kaydet' }))
    expect(onSave).toHaveBeenLastCalledWith({ ...DEFAULT_ASSISTANT_APPEARANCE, customImage: null })
    prepare.mockRestore()
  })
  it('saves a preset without leaking UI labels into the strict preference contract', async () => {
    const onSave = vi.fn(async value => value)
    render(<AssistantAppearanceEditor appearance={DEFAULT_ASSISTANT_APPEARANCE} systemDark={false} onSave={onSave} onReload={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Yeşil' }))
    await user.click(screen.getByRole('button', { name: 'Görünümü Kaydet' }))
    expect(onSave).toHaveBeenCalledWith({ ...DEFAULT_ASSISTANT_APPEARANCE, accentColor: '#15803d', characterColor: '#15803d' })
    expect(await screen.findByRole('status')).toHaveTextContent('hesabınıza kaydedildi')
  })
  it('discards a late result from the previous account', async () => {
    let resolveA!: (value: Awaited<ReturnType<AssistantAppearancePort['load']>>) => void
    let resolveB!: typeof resolveA
    const port = { load: vi.fn().mockImplementationOnce(() => new Promise(r => { resolveA = r })).mockImplementationOnce(() => new Promise(r => { resolveB = r })), save: vi.fn() }
    const wrapper = (id: string) => <SessionContext.Provider value={session(id)}><AssistantAppearanceProvider port={port}><Probe /></AssistantAppearanceProvider></SessionContext.Provider>
    const view = render(wrapper('account-a'))
    view.rerender(wrapper('account-b'))
    await act(async () => { resolveB({ userId: 'account-b', version: 1, appearance: { ...DEFAULT_ASSISTANT_APPEARANCE, accentColor: '#2563eb' } }) })
    await act(async () => { resolveA({ userId: 'account-a', version: 1, appearance: { ...DEFAULT_ASSISTANT_APPEARANCE, accentColor: '#be185d' } }) })
    expect(screen.getByTestId('accent')).toHaveTextContent('#2563eb')
  })
  it('discards an old account save after a new account has loaded its own image and preferences', async () => {
    const saveError = vi.fn()
    let resolveSave!: (value: Awaited<ReturnType<AssistantAppearancePort['save']>>) => void
    const port = { load: vi.fn().mockResolvedValueOnce({ userId: 'account-a', version: 1, appearance: DEFAULT_ASSISTANT_APPEARANCE }).mockResolvedValueOnce({ userId: 'account-b', version: 1, appearance: { ...DEFAULT_ASSISTANT_APPEARANCE, accentColor: '#2563eb' } }),
      save: vi.fn(() => new Promise<Awaited<ReturnType<AssistantAppearancePort['save']>>>(resolve => { resolveSave = resolve })) }
    function SaveProbe() {
      const model = useAssistantAppearance()
      return <><span data-testid="accent">{model.appearance.accentColor}</span><span>{model.status}</span><button onClick={() => { void model.save({ ...model.appearance, customImage: 'data:image/png;base64,aGVsbG8=' }).catch(saveError) }}>Save</button></>
    }
    const wrapper = (id: string) => <SessionContext.Provider value={session(id)}><AssistantAppearanceProvider port={port}><SaveProbe /></AssistantAppearanceProvider></SessionContext.Provider>
    const view = render(wrapper('account-a'))
    await screen.findByText('ready')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    view.rerender(wrapper('account-b'))
    await waitFor(() => expect(screen.getByTestId('accent')).toHaveTextContent('#2563eb'))
    await act(async () => { resolveSave({ userId: 'account-a', version: 2, appearance: { ...DEFAULT_ASSISTANT_APPEARANCE, accentColor: '#be185d', customImage: 'data:image/png;base64,aGVsbG8=' } }) })
    expect(screen.getByTestId('accent')).toHaveTextContent('#2563eb')
    expect(screen.getByText('ready')).toBeInTheDocument()
    expect(saveError).toHaveBeenCalledWith(expect.objectContaining({ kind: 'account_changed' }))
  })
  it('does not overwrite a successful save with an older focus refresh', async () => {
    let refresh!: (value: Awaited<ReturnType<AssistantAppearancePort['load']>>) => void
    const port = { load: vi.fn().mockResolvedValueOnce({ userId: 'account-a', version: 1, appearance: DEFAULT_ASSISTANT_APPEARANCE }).mockImplementationOnce(() => new Promise(r => { refresh = r })),
      save: vi.fn(async (_id, _version, appearance) => ({ userId: 'account-a', version: 2, appearance })) }
    render(<SessionContext.Provider value={session('account-a')}><AssistantAppearanceProvider port={port}><Probe /></AssistantAppearanceProvider></SessionContext.Provider>)
    await screen.findByText('ready')
    act(() => window.dispatchEvent(new Event('focus')))
    await waitFor(() => expect(port.load).toHaveBeenCalledTimes(2))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await act(async () => { refresh({ userId: 'account-a', version: 1, appearance: DEFAULT_ASSISTANT_APPEARANCE }) })
    expect(screen.getByTestId('accent')).toHaveTextContent('#15803d')
    expect(port.save).toHaveBeenCalledWith('account-a', 1, expect.objectContaining({ accentColor: '#15803d' }))
  })
  it('keeps readable text and character eyes for extreme colors', () => {
    expect(contrastInk('#ffffff')).toBe('#111111')
    expect(contrastInk('#000000')).toBe('#ffffff')
  })
  it.each(['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#00ffff', '#ff00ff', '#ff8000', '#808080', '#4a82b7', '#eff2fa'])(
    'previews and saves the selected character color %s without whitening it', async (characterColor) => {
      const onSave = vi.fn(async value => value)
      render(<AssistantAppearanceEditor appearance={DEFAULT_ASSISTANT_APPEARANCE} systemDark={false} onSave={onSave} onReload={vi.fn()} />)
      fireEvent.change(screen.getByLabelText('Karakter rengi'), { target: { value: characterColor } })
      expect(screen.getByLabelText('Karakter rengi')).toHaveValue(characterColor)
      expect(screen.getByRole('img', { name: 'Touch kaplama önizlemesi' })).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Görünümü Kaydet' }))
      expect(onSave).toHaveBeenCalledWith({ ...DEFAULT_ASSISTANT_APPEARANCE, characterColor })
    },
  )
})
