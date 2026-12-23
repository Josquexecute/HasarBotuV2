import { lazy, Suspense, useRef, useState } from 'react'
const AuditLog = lazy(async () => ({ default: (await import('./AuditLog')).AuditLog }))
const FolderRecovery = lazy(async () => ({ default: (await import('./FolderRecovery')).FolderRecovery }))
const ServicesAdministration = lazy(async () => ({ default: (await import('./OfficeAdministration')).ServicesAdministration }))
const InsurersAdministration = lazy(async () => ({ default: (await import('./OfficeAdministration')).InsurersAdministration }))
const DocumentRulesAdministration = lazy(async () => ({ default: (await import('./OfficeAdministration')).DocumentRulesAdministration }))
const PermissionsAdministration = lazy(async () => ({ default: (await import('./OfficeAdministration')).PermissionsAdministration }))
import { Archive, Building2, CheckCircle2, ClipboardList, FileCog, FolderOpen, KeyRound, Plus, RefreshCw, Settings2, ShieldAlert, ShieldCheck, Store, UserRoundCog, UsersRound, X, type LucideIcon } from 'lucide-react'
import { managementServices, managementUsers } from '../../mocks/workspaces'
import { getConfiguredDataSource, type DataSourceKind } from '../../data/ports'
import { useSession } from '../../app/sessionContext'
import { useUsers } from '../../data/useUsers'
import type { RoleCodeRecord, UserCreateInput, UserSummaryRecord, UsersDataPort } from '../../data/usersPort'
import '../../styles/office-workspace.css'
import './management.css'
import { useV1ImportQuarantines } from '../../data/useV1ImportQuarantines'
import type { V1ImportQuarantineDataPort } from '../../data/v1ImportQuarantinePort'

const ROLE_LABELS: Readonly<Record<RoleCodeRecord, string>> = {
  admin: 'Yönetici',
  expert: 'Eksper',
  case_manager: 'Dosya Sorumlusu',
  secretary: 'Sekreter',
  accounting: 'Muhasebe',
  read_only: 'Salt Okunur',
}

/**
 * HB-011 kaynak-bazlı yetki matrisi. Bu tablo SUNUCUDA GERÇEKTEN uygulanan
 * rol kapılarının birebir yansımasıdır (`services/api/src/**\/routes.ts`
 * içindeki `WRITE_ROLES` / `APPROVE_ROLES` / `FINANCIAL_READ_ROLES` sabitleri).
 * Yetkiyi burası vermez; burası yalnız yürürlükteki kapıyı görünür kılar.
 * Sunucudaki bir sabit değişirse bu satır da güncellenmelidir.
 */
interface PermissionMatrixRow {
  readonly resource: string
  readonly roles: readonly RoleCodeRecord[]
  readonly note: string
}

/** Tüm rol kodları; matris sütun sırası ve rol seçim kutularının sırası ortaktır. */
const ALL_ROLES: readonly RoleCodeRecord[] = ['admin', 'expert', 'case_manager', 'secretary', 'accounting', 'read_only']

const PERMISSION_MATRIX: readonly PermissionMatrixRow[] = [
  { resource: 'Dosya görüntüleme', roles: ALL_ROLES, note: 'Kendi organizasyonu ile sınırlı' },
  { resource: 'Dosya oluşturma ve güncelleme', roles: ['admin', 'expert', 'case_manager', 'secretary', 'accounting'], note: 'Salt Okunur hariç' },
  { resource: 'Not ve görev', roles: ['admin', 'expert', 'case_manager', 'secretary'], note: 'Operasyon kullanıcıları' },
  { resource: 'Evrak kaydı', roles: ['admin', 'expert', 'case_manager', 'secretary'], note: 'Not/görev ile aynı sınıf' },
  { resource: 'Dosya kapatma ve yeniden açma', roles: ['admin', 'expert', 'case_manager'], note: 'Kritik işlem · plan → onay' },
  { resource: 'Klasör kurulumu, taşıma ve konum atama', roles: ['admin', 'expert', 'case_manager'], note: 'Kritik işlem · fiziksel yol' },
  { resource: 'Değer Kaybı ve Poliçe Analizi düzenleme', roles: ['admin', 'expert', 'case_manager'], note: 'Sürümlü taslak' },
  { resource: 'Değer Kaybı ve Poliçe Analizi onayı', roles: ['admin', 'expert'], note: 'İnsan onayı zorunlu' },
  { resource: 'Kapanma ücreti adayı', roles: ['admin', 'expert', 'case_manager'], note: 'Kaynak belge + sayfa zorunlu' },
  { resource: 'Kapanma ücreti onayı', roles: ['admin', 'expert', 'accounting'], note: 'Kritik işlem' },
  { resource: 'Mali tutar görüntüleme', roles: ['admin', 'expert', 'case_manager', 'accounting'], note: 'Diğer rollerde tutarlar gizlenir' },
  { resource: 'Envanterde telefon dışa aktarımı', roles: ['admin', 'expert', 'case_manager'], note: 'PII sütunları' },
  { resource: 'Audit kayıtlarını görüntüleme', roles: ['admin'], note: 'Yalnız yönetici' },
  { resource: 'V1 aktarım karantinasını görüntüleme', roles: ['admin'], note: 'Salt okunur · çözüm aksiyonu yok' },
  { resource: 'Kullanıcı ve rol yönetimi', roles: ['admin'], note: 'Kendi yönetici rolü kaldırılamaz' },
  { resource: 'File Agent kaydı ve güncellemesi', roles: ['admin'], note: 'Yalnız yönetici' },
]

function PermissionMatrixPanel() {
  return (
    <section className="office-table-panel management-grid__wide">
      <header className="panel-heading">
        <div>
          <h2>Kaynak Bazlı Yetki Matrisi</h2>
          <span>Sunucuda uygulanan gerçek kapılar · yetki burada verilmez, yalnız görünür kılınır</span>
        </div>
        <UserRoundCog size={18} />
      </header>
      <div className="table-scroll">
        <table className="data-table permission-matrix">
          <thead>
            <tr>
              <th scope="col">Kaynak / İşlem</th>
              {ALL_ROLES.map((role) => <th key={role} scope="col">{ROLE_LABELS[role]}</th>)}
              <th scope="col">Not</th>
            </tr>
          </thead>
          <tbody>
            {PERMISSION_MATRIX.map((row) => (
              <tr key={row.resource}>
                <th scope="row"><strong>{row.resource}</strong></th>
                {ALL_ROLES.map((role) => (
                  <td key={role} className="role-cell">
                    {row.roles.includes(role)
                      ? <span aria-label={`${ROLE_LABELS[role]}: yetkili`}>✓</span>
                      : <span aria-label={`${ROLE_LABELS[role]}: yetkisiz`}>—</span>}
                  </td>
                ))}
                <td className="role-cell">{row.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

const SystemManagement = lazy(async () => ({ default: (await import('../diagnostics/SystemManagement')).SystemManagement }))

type ManagementTab =
  | 'Sistem Yönetimi'
  | 'Kullanıcılar' | 'Servisler' | 'Sigorta Şirketleri' | 'V1 Aktarım Karantinası' | 'Belge Kuralları' | 'Erişim ve Yetki' | 'İşlem Kayıtları' | 'Klasör Bağlantıları'

const managementGroups: readonly { label: string; items: readonly { tab: ManagementTab; icon: LucideIcon; apiOnly?: boolean }[] }[] = [
  { label: 'Hesap ve erişim', items: [
    { tab: 'Kullanıcılar', icon: UsersRound },
    { tab: 'Erişim ve Yetki', icon: KeyRound },
  ] },
  { label: 'Ofis', items: [
    { tab: 'Klasör Bağlantıları', icon: FolderOpen, apiOnly: true },
    { tab: 'Servisler', icon: Store },
    { tab: 'Sigorta Şirketleri', icon: Building2, apiOnly: true },
    { tab: 'Belge Kuralları', icon: FileCog },
  ] },
  { label: 'Sistem ve denetim', items: [
    { tab: 'Sistem Yönetimi', icon: Settings2, apiOnly: true },
    { tab: 'İşlem Kayıtları', icon: ClipboardList, apiOnly: true },
    { tab: 'V1 Aktarım Karantinası', icon: Archive, apiOnly: true },
  ] },
]

function usersLoadMessage(status: string): string | null {
  if (status === 'loading') return 'Gerçek kullanıcı ve rol verisi yükleniyor…'
  if (status === 'unauthorized') return 'Oturum gerekli; kullanıcı listesi gösterilmez.'
  if (status === 'forbidden') return 'Rol yönetimi yalnız yönetici rolüne açıktır.'
  if (status === 'unavailable') return 'Kullanıcı servisine ulaşılamıyor.'
  return null
}

/**
 * HB-011: gerçek rol atama. Yalnız `admin` oturumunda gösterilir (uç zaten
 * sunucuda admin-only'dir; bu yalnız kullanıcı deneyimidir). Kaydetme gerçek
 * `PATCH /api/v1/users/:userId/roles` çağırır; sürüm çakışması/self-lockout
 * ayrı mesajlarla yüzeye çıkar.
 */
function ManagementUsersAdminContent({ port }: { port?: UsersDataPort }) {
  const { items, status, reload, updateRoles, updateName, savingUserId, createUser, creating } = useUsers(true, port)
  const [showCreate, setShowCreate] = useState(false)
  const [notice, setNotice] = useState('')
  const message = usersLoadMessage(status)

  if (status !== 'ok') {
    return (
      <section className="office-table-panel">
        <header className="panel-heading">
          <div><h2>Kullanıcı ve Rol Yönetimi</h2><span>Gerçek rol ataması</span></div>
          <UsersRound size={18} />
        </header>
        <div className="management-state">
          <p role={status === 'loading' ? 'status' : 'alert'}>{message ?? 'Veri hazırlanıyor…'}</p>
          <button className="button" type="button" onClick={reload}><RefreshCw size={15} /> Yeniden dene</button>
        </div>
      </section>
    )
  }

  return (
    <section className="office-table-panel">
      <header className="panel-heading">
        <div>
          <h2>Kullanıcı ve Rol Yönetimi</h2>
          <span>{items.length} gerçek kullanıcı · rol değişikliği anında etkili olur</span>
        </div>
        <button className="button button--primary" type="button" disabled={creating || showCreate} onClick={() => { setShowCreate(true); setNotice('') }}>
          <Plus size={15} /> Kullanıcı Ekle
        </button>
      </header>
      {showCreate && <UserCreateForm saving={creating} onCreate={createUser} onCancel={() => setShowCreate(false)} onCreated={() => { setShowCreate(false); setNotice('Kullanıcı kaydedildi. Dosyalarda sorumlu veya eksper olarak seçebilirsiniz.') }} />}
      {notice && <p className="management-empty" role="status">{notice}</p>}
      <div className="table-scroll">
        <table className="data-table user-role-table">
          <thead><tr><th>Kullanıcı</th><th>Roller</th><th>Durum</th><th></th></tr></thead>
          <tbody>
            {items.map((user) => (
              <UserRoleRow
                key={user.id}
                user={user}
                saving={savingUserId === user.id}
                onSave={(roles) => updateRoles(user.id, { roles, expectedVersion: user.version })}
                onNameSave={(displayName, expectedVersion) => updateName(user.id, { displayName, expectedVersion })}
              />
            ))}
          </tbody>
        </table>
      </div>
      {items.length === 0 && <p className="management-empty">Bu organizasyonda kayıtlı kullanıcı bulunamadı.</p>}
    </section>
  )
}

function UserCreateForm({ saving, onCreate, onCancel, onCreated }: {
  saving: boolean
  onCreate: (input: UserCreateInput) => Promise<{ ok: true } | { ok: false; kind: string }>
  onCancel: () => void
  onCreated: () => void
}) {
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [roles, setRoles] = useState<readonly RoleCodeRecord[]>([])
  const [error, setError] = useState('')

  const submit = async () => {
    if (saving || !displayName.trim() || !roles.length) return
    setError('')
    const result = await onCreate({ displayName: displayName.trim(), email: email.trim(), password, roles })
    if (result.ok) { setPassword(''); onCreated(); return }
    if (result.kind === 'email_in_use') setError('Bu e-posta adresiyle bir kullanıcı zaten kayıtlı. Mevcut kullanıcıyı kontrol edin.')
    else if (result.kind === 'validation') setError('Ad, geçerli e-posta, 10–128 karakterlik parola ve en az bir rol gereklidir.')
    else if (result.kind === 'forbidden') setError('Kullanıcı ekleme yetkiniz yok.')
    else if (result.kind === 'unauthorized') setError('Oturum sona erdi. Tekrar giriş yapın.')
    else setError('Kullanıcı kaydedilemedi. Bilgilerinizi koruduk; bağlantıyı kontrol edip tekrar deneyin.')
  }

  return (
    <form className="user-create-form" aria-label="Yeni kullanıcı" onSubmit={event => { event.preventDefault(); void submit() }}>
      <h3>Yeni Kullanıcı</h3>
      <fieldset disabled={saving}>
        <div className="user-create-fields">
          <label>Ad Soyad<input name="displayName" autoComplete="name" required maxLength={200} value={displayName} onChange={event => setDisplayName(event.target.value)} /></label>
          <label>Giriş E-postası<input name="email" type="email" autoComplete="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} /></label>
          <label>Başlangıç Parolası<input name="password" type="password" autoComplete="new-password" required minLength={10} maxLength={128} value={password} onChange={event => setPassword(event.target.value)} /><small>10–128 karakter. Kullanıcı girişte bu parolayı kullanır.</small></label>
        </div>
        <fieldset className="user-create-roles">
          <legend>Roller — en az bir rol seçin</legend>
          <div className="role-checkbox-group">{ALL_ROLES.map(role => <label key={role} className="role-checkbox"><input type="checkbox" checked={roles.includes(role)} onChange={() => setRoles(current => current.includes(role) ? current.filter(value => value !== role) : [...current, role])} />{ROLE_LABELS[role]}</label>)}</div>
        </fieldset>
        <div className="user-create-actions">
          <button className="button button--primary" type="submit" disabled={!displayName.trim() || roles.length === 0}>{saving ? 'Kaydediliyor…' : 'Kullanıcıyı Kaydet'}</button>
          <button className="button button--secondary" type="button" onClick={onCancel}>Vazgeç</button>
        </div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </form>
  )
}

function UserNameEditor({ user, saving, onSave }: {
  user: UserSummaryRecord
  saving: boolean
  onSave: (name: string, version: number) => Promise<{ ok: true } | { ok: false; kind: string }>
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [version, setVersion] = useState(user.version)
  const [error, setError] = useState('')
  const busy = useRef(false)
  if (!editing) return <><strong>{user.displayName}</strong><br /><small>{user.email}</small><br /><button className="button button--secondary" type="button" disabled={saving} aria-label={`${user.displayName} ad soyadını düzenle`} onClick={() => { setDraft(user.displayName); setVersion(user.version); setError(''); setEditing(true) }}>Ad Soyadı Düzenle</button></>
  async function submit() {
    if (busy.current) return
    busy.current = true
    try {
      const { accountDisplayNameSchema } = await import('@hasarbotu/contracts')
      const parsed = accountDisplayNameSchema.safeParse(draft)
      if (!parsed.success) { setError('Ad soyad 1–160 karakter olmalıdır.'); return }
      const outcome = await onSave(parsed.data, version)
      if (outcome.ok) { setEditing(false); return }
      setError(outcome.kind === 'conflict' ? 'Kayıt değişti. Düzenlemeyi kapatıp güncel bilgilerle yeniden açın.' : 'Ad soyad kaydedilemedi. Tekrar deneyin.')
    } catch { setError('Ad soyad kaydedilemedi. Tekrar deneyin.') }
    finally { busy.current = false }
  }
  return <form onSubmit={event => { event.preventDefault(); void submit() }}>
    <label className="settings-field"><span>Ad Soyad</span><input aria-label={`Ad Soyad: ${user.email}`} autoFocus required maxLength={160} value={draft} disabled={saving} onChange={event => setDraft(event.target.value)} /></label>
    <div className="tracking-actions"><button className="button button--primary" disabled={saving || !draft.trim()}>Ad Soyadı Kaydet</button><button className="button button--secondary" type="button" disabled={saving} onClick={() => setEditing(false)}>Vazgeç</button></div>
    {error && <p role="alert">{error}</p>}
  </form>
}

function UserRoleRow({ user, saving, onSave, onNameSave }: {
  user: UserSummaryRecord
  saving: boolean
  onSave: (roles: readonly RoleCodeRecord[]) => Promise<{ ok: true } | { ok: false; kind: string }>
  onNameSave: (name: string, version: number) => Promise<{ ok: true } | { ok: false; kind: string }>
}) {
  const [draft, setDraft] = useState<readonly RoleCodeRecord[]>(user.roles)
  const [feedback, setFeedback] = useState<string | null>(null)
  const dirty = draft.length !== user.roles.length || draft.some((role) => !user.roles.includes(role))

  const toggle = (role: RoleCodeRecord) => {
    setFeedback(null)
    setDraft((current) => current.includes(role) ? current.filter((item) => item !== role) : [...current, role])
  }

  const save = async () => {
    const result = await onSave(draft)
    if (result.ok) {
      setFeedback('Roller güncellendi.')
      return
    }
    if (result.kind === 'self_lockout') setFeedback('Kendi yönetici rolünüzü kaldıramazsınız.')
    else if (result.kind === 'conflict') setFeedback('Kayıt başka bir işlemle değişti; liste yenilendi.')
    else if (result.kind === 'forbidden') setFeedback('Rol değiştirme yetkiniz yok.')
    else if (result.kind === 'validation') setFeedback('En az bir rol seçilmelidir.')
    else setFeedback('Rol güncellenemedi.')
  }

  return (
    <tr>
      <td><UserNameEditor user={user} saving={saving} onSave={onNameSave} /></td>
      <td>
        <div className="role-checkbox-group">
          {ALL_ROLES.map((role) => (
            <label key={role} className="role-checkbox">
              <input
                type="checkbox"
                checked={draft.includes(role)}
                disabled={saving}
                onChange={() => toggle(role)}
              /> {ROLE_LABELS[role]}
            </label>
          ))}
        </div>
      </td>
      <td><span className={`status-pill ${user.status === 'active' ? 'status-pill--open' : 'status-pill--waiting'}`}>{user.status === 'active' ? 'Aktif' : user.status === 'pending' ? 'Onay bekliyor' : 'Pasif'}</span></td>
      <td>
        <button className="button button--secondary" type="button" disabled={!dirty || saving || draft.length === 0} onClick={save}>
          {saving ? 'Kaydediliyor…' : user.status === 'pending' ? 'Onayla ve rol ata' : 'Kaydet'}
        </button>
        {feedback !== null && <p className="role-row-feedback" role="status">{feedback}</p>}
      </td>
    </tr>
  )
}

const QUARANTINE_REASON_LABELS = {
  claim_type_unresolved: 'Dosya türü çözülemedi',
  ambiguous_target: 'Hedef dosya belirsiz',
  genuine_evidence_conflict: 'Belge kanıtı çelişkili',
  malformed_source: 'Kaynak biçimi bozuk',
} as const

function formatQuarantineDate(value: string): string {
  return new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value))
}

function ManagementQuarantineContent({ port }: { readonly port?: V1ImportQuarantineDataPort }) {
  const { page, status, reload } = useV1ImportQuarantines(port)
  if (status !== 'ok' || page === null) {
    const message = status === 'loading'
      ? 'V1 aktarım karantinası yükleniyor…'
      : status === 'forbidden'
        ? 'Bu görünüm yalnız yöneticilere açıktır.'
        : status === 'unauthorized'
          ? 'Oturum gerekli; karantina kayıtları gösterilmez.'
          : 'Karantina raporlama servisine ulaşılamıyor.'
    return (
      <section className="office-table-panel">
        <header className="panel-heading"><div><h2>V1 Aktarım Karantinası</h2><span>Salt okunur görünüm</span></div><ShieldAlert size={18} /></header>
        <div className="management-state"><p role={status === 'loading' ? 'status' : 'alert'}>{message}</p><button className="button" type="button" onClick={reload}><RefreshCw size={15} /> Yeniden dene</button></div>
      </section>
    )
  }
  return (
    <section className="office-table-panel">
      <header className="panel-heading">
        <div><h2>V1 Aktarım Karantinası</h2><span>{page.totalItems} çözümlenmemiş kaynak · salt okunur</span></div>
        <ShieldAlert size={18} />
      </header>
      {page.items.length === 0 ? <p className="management-empty">Çözümlenmemiş V1 aktarım kaydı bulunmuyor.</p> : (
        <div className="table-scroll">
          <table className="data-table quarantine-table">
            <thead><tr><th>Neden</th><th>Kaynak</th><th>Aday hedef</th><th>Kanıt özeti</th><th>Tarih</th><th>Durum</th></tr></thead>
            <tbody>{page.items.map((item) => (
              <tr key={item.id}>
                <td><strong>{QUARANTINE_REASON_LABELS[item.reason]}</strong><br /><small>{item.reasonCode}</small></td>
                <td><strong>{item.sourceRelativePath}</strong><br /><small>Token: {item.sourceToken}</small></td>
                <td>{item.candidateTargets.length === 0
                  ? 'Aday yok'
                  : item.candidateTargets.map((candidate) => `${candidate.officeCaseNumber} · ${candidate.caseType === null ? 'Seçiniz' : candidate.caseType === 'traffic' ? 'Trafik' : 'Kasko'}`).join(', ')}</td>
                <td>{item.evidenceSummary.detectedCaseType === null ? 'Tür belirlenemedi' : item.evidenceSummary.detectedCaseType === 'traffic' ? 'Trafik sinyali' : 'Kasko sinyali'} · {item.evidenceSummary.evidenceCount} kanıt</td>
                <td>{formatQuarantineDate(item.createdAt)}</td>
                <td><span className="status-pill status-pill--waiting">Çözümlenmedi</span></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  )
}

export function ManagementPage({ usersPort, quarantinePort }: {
  readonly usersPort?: UsersDataPort
  readonly quarantinePort?: V1ImportQuarantineDataPort
} = {}) {
  const [source] = useState<DataSourceKind>(getConfiguredDataSource)
  const { user } = useSession()
  const isAdmin = user?.roles.includes('admin') ?? false

  const [activeTab, setActiveTab] = useState<ManagementTab>(() => {
    const section = isAdmin && new URLSearchParams(window.location.search).get('bolum')
    if (section === 'klasorler' && source === 'api') return 'Klasör Bağlantıları'
    return section === 'kayitlar' ? 'İşlem Kayıtları' : 'Kullanıcılar'
  })
  const [notice, setNotice] = useState('')
  const showAdminUsers = activeTab === 'Kullanıcılar' && isAdmin

  if (source === 'api' && !isAdmin) return <main className="page office-page"><section className="page-heading"><h1>Erişim yetkiniz yok</h1><p role="alert">Yönetim ekranı yalnızca yöneticilere açıktır.</p></section></main>

  const sections = managementGroups
    .map(group => ({ ...group, items: group.items.filter(item => !item.apiOnly || isAdmin && source === 'api') }))
    .filter(group => group.items.length > 0)

  return (
    <main className="page office-page office-workspace office-workspace-theme">
      <header className="office-workspace-rail">
        <h1 className="office-workspace-title"><ShieldCheck size={23} aria-hidden="true" />Yönetim</h1>
        <nav className="office-workspace-nav" aria-label="Yönetim bölümleri">
          {sections.map(({ label, items }) => (
            <div className="management-navigation__group" key={label}>
              <span>{label}</span>
              {items.map(({ tab, icon: Icon }) => (
                <button key={tab} type="button" aria-current={activeTab === tab ? 'true' : undefined} onClick={() => setActiveTab(tab)}>
                  <Icon size={17} aria-hidden="true" /><span>{tab}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        <label className="office-workspace-select">
          <span className="sr-only">Yönetim bölümü</span>
          <select value={activeTab} onChange={event => setActiveTab(event.target.value as ManagementTab)}>
            {sections.map(({ label, items }) => <optgroup key={label} label={label}>{items.map(({ tab }) => <option key={tab}>{tab}</option>)}</optgroup>)}
          </select>
        </label>
      </header>
      <div className="office-scroll office-workspace-content management-content" key={activeTab}>
        {source === 'mock' && (
          <button className="button button--primary" type="button" onClick={() => setNotice(`${activeTab} için yeni kayıt formu mock olarak hazırlandı.`)}>
            <Plus size={15} /> Yeni Kayıt
          </button>
        )}
        <Suspense fallback={<p role="status">Yükleniyor…</p>}>
        {activeTab === 'Sistem Yönetimi' && isAdmin && source === 'api' && <SystemManagement />}
        {activeTab === 'Klasör Bağlantıları' && isAdmin && source === 'api' && <FolderRecovery />}
        {activeTab === 'Servisler' && isAdmin && source === 'api' && <ServicesAdministration />}
        {activeTab === 'Sigorta Şirketleri' && isAdmin && source === 'api' && <InsurersAdministration />}
        {activeTab === 'Belge Kuralları' && source === 'api' && <DocumentRulesAdministration canEdit={isAdmin} />}
        {activeTab === 'Erişim ve Yetki' && source === 'api' && <PermissionsAdministration canEdit={isAdmin} />}
        {activeTab === 'İşlem Kayıtları' && isAdmin && source === 'api' && <AuditLog />}
        {showAdminUsers && source === 'api' && <ManagementUsersAdminContent port={usersPort} />}
        {activeTab === 'V1 Aktarım Karantinası' && isAdmin && source === 'api' && <ManagementQuarantineContent port={quarantinePort} />}
        {activeTab === 'Kullanıcılar' && source === 'mock' && <section className="office-table-panel"><header className="panel-heading"><div><h2>Kullanıcı ve Sorumlu Listesi</h2><span>Başlangıçta herkes tüm dosyaları görebilir</span></div><UsersRound size={18} /></header><div className="table-scroll"><table className="data-table"><thead><tr><th>Kullanıcı</th><th>Rol</th><th>Atanmış Dosya</th><th>Durum</th><th>Operasyon Yetkisi</th></tr></thead><tbody>{managementUsers.map((user) => <tr key={user.id}><td><strong>{user.name}</strong></td><td>{user.role}</td><td>{user.assigned}</td><td><span className="status-pill status-pill--open">{user.status}</span></td><td>Görüntüle · Not · Görev</td></tr>)}</tbody></table></div></section>}
        {activeTab === 'Servisler' && source === 'mock' && <section className="office-table-panel"><header className="panel-heading"><div><h2>Servis Listesi</h2><span>Değişiklik geçmişi mock olarak korunur</span></div><Store size={18} /></header><div className="table-scroll"><table className="data-table"><thead><tr><th>Servis Adı</th><th>Tür</th><th>Telefon</th><th>Açık Dosya</th><th>Durum</th></tr></thead><tbody>{managementServices.map((service) => <tr key={service.id}><td><strong>{service.name}</strong></td><td>{service.kind}</td><td>{service.phone}</td><td>{service.openCases}</td><td><span className="status-pill status-pill--open">Aktif</span></td></tr>)}</tbody></table></div></section>}
        {activeTab === 'Belge Kuralları' && source === 'mock' && <div className="management-grid"><section className="info-panel"><header><h2>Trafik</h2><FileCog size={17} /></header><p>Ana dosya türlerinden biridir. Değer Kaybı süreci zorunludur.</p><ul className="rule-list"><li>Poliçeler, ruhsatlar ve ehliyetler</li><li>Zabıt yoksa KTT veya Beyan</li><li>Zabıt yoksa Tramer Sonucu</li></ul></section><section className="info-panel"><header><h2>Kasko</h2><FileCog size={17} /></header><p>Ana dosya türlerinden biridir. Değer Kaybı isteğe bağlıdır.</p><ul className="rule-list"><li>Kasko Poliçe, SBM Ağır Hasar</li><li>K Ruhsat ve K Ehliyet</li><li>Rüculu dosyada karşı araç evrakları</li></ul></section><section className="alert-panel alert-panel--warning management-grid__wide"><ShieldCheck size={17} /><div><strong>Yalnız iki dosya türü vardır</strong><span>Değer Kaybı bağımsız dosya türü olarak oluşturulamaz.</span></div></section></div>}
        {activeTab === 'Erişim ve Yetki' && source === 'mock' && <div className="management-grid"><PermissionMatrixPanel /><section className="info-panel management-grid__wide"><header><h2>AI Güvenlik Sınırı</h2><ShieldCheck size={17} /></header><ul className="rule-list"><li>Dosya kapatamaz</li><li>Klasör taşıyamaz</li><li>E-posta gönderemez</li><li>PERT veya Değer Kaybı kararını kesinleştiremez</li></ul></section></div>}
        </Suspense>
      </div>
      {notice && <button className="prototype-toast" type="button" onClick={() => setNotice('')}><CheckCircle2 size={15} />{notice}<X size={14} /></button>}
    </main>
  )
}
