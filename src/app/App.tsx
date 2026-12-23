import { lazy, Suspense, useEffect, useState } from 'react'
import { BrowserRouter, Route, Routes, useLocation } from 'react-router'
import { AppShell } from '../components/AppShell'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { LoadingState } from '../components/StateViews'
import { CasesPage } from '../features/cases/CasesPage'
import { ClosedCasesPage } from '../features/closed/ClosedCasesPage'
import { DashboardPage } from '../features/dashboard/DashboardPage'
import { NotificationsPage } from '../features/notifications/NotificationsPage'
import { PlaceholderPage } from '../features/placeholder/PlaceholderPage'
import { LoginPage } from '../features/auth/LoginPage'
import { SessionProvider } from './session'
import { AssistantAppearanceProvider } from '../features/assistant/AssistantAppearanceProvider'
import { useSession } from './sessionContext'
import { PERSISTENCE_ERROR_EVENT, usePersistentState } from './usePersistentState'
import { UserDirectorySync } from './UserDirectorySync'
const TrackingPopup = lazy(async () => ({ default: (await import('../features/tracking/TrackingPopup')).TrackingPopup }))
const ReportsPage = lazy(async () => ({ default: (await import('../features/reports/ReportsPage')).ReportsPage }))
const ManagementPage = lazy(async () => ({ default: (await import('../features/management/ManagementPage')).ManagementPage }))
const SettingsPage = lazy(async () => ({ default: (await import('../features/settings/SettingsPage')).SettingsPage }))
const LegislationPage = lazy(async () => ({ default: (await import('../features/legislation/LegislationPage')).LegislationPage }))
const DesktopAssistantPanel = lazy(async () => ({ default: (await import('../features/assistant/DesktopAssistantPanel')).DesktopAssistantPanel }))
const ValueLossApplicationsPage = lazy(() => import('../features/value-loss-applications/ValueLossApplicationsPage'))

const CaseDetailPage = lazy(async () => {
  const module = await import('../features/cases/CaseDetailPage')
  return { default: module.CaseDetailPage }
})

interface AppRoutesProps {
  theme: 'light' | 'dark'
  collapsed: boolean
  onThemeChange: (theme: 'light' | 'dark') => void
  onSidebarChange: (collapsed: boolean) => void
}

function AppRoutes(props: AppRoutesProps) {
  const location = useLocation()
  return (
    <Routes>
      <Route path="/" element={<DashboardPage />} />
      <Route path="/dosyalar" element={<CasesPage />} />
      <Route path="/deger-kaybi" element={<ValueLossApplicationsPage />} />
      <Route path="/deger-kaybi/:applicationId" element={<ValueLossApplicationsPage />} />
      <Route path="/dosyalar/:caseId" element={<CaseDetailPage />} />
      <Route path="/dosyalar/:caseId/agir-hasar" element={<CaseDetailPage legacyTab="overview" />} />
      <Route path="/dosyalar/:caseId/pert" element={<CaseDetailPage legacyTab="overview" />} />
      <Route path="/dosyalar/:caseId/heavy-damage" element={<CaseDetailPage legacyTab="overview" />} />
      <Route path="/dosyalar/:caseId/evrak-fotograf" element={<CaseDetailPage legacyTab="documents" />} />
      <Route path="/dosyalar/:caseId/evrak-ve-fotograf" element={<CaseDetailPage legacyTab="documents" />} />
      <Route path="/dosyalar/:caseId/photos" element={<CaseDetailPage legacyTab="documents" />} />
      <Route path="/kapanan-dosyalar" element={<ClosedCasesPage />} />
      <Route path="/raporlar-ve-ucretler" element={<ReportsPage />} />
      <Route path="/mevzuat-ve-ai" element={<LegislationPage />} />
      <Route path="/bildirimler" element={<NotificationsPage />} />
      <Route path="/yonetim" element={<ManagementPage key={location.key} />} />
      <Route path="/ayarlar" element={<SettingsPage theme={props.theme} collapsed={props.collapsed} onThemeChange={props.onThemeChange} onSidebarChange={props.onSidebarChange} />} />
      <Route path="*" element={<PlaceholderPage title="Sayfa Bulunamadı" description="İstenen sayfa bulunamadı." bullets={['Ana navigasyonu kullanın', 'Dosyalar ekranına dönebilirsiniz']} />} />
    </Routes>
  )
}

interface AppGateProps extends AppRoutesProps {
  collapsed: boolean
  onMenuToggle: () => void
  onThemeToggle: () => void
}

/**
 * Oturum kapisi: development/test `mock` modda baseline aynen render edilir.
 * `api` modda oturum bootstrap edilene kadar yukleme, oturum yoksa/sona erdiyse
 * login ekrani; yalniz kimlikli oturumda korumali uygulama rotalari acilir.
 * Production build veri kaynagini zorunlu `api` olarak cozer.
 */
function AppGate(props: AppGateProps) {
  const session = useSession()

  if (window.location.pathname === '/touch-assistant') {
    return <Suspense fallback={<LoadingState label="Asistan hazırlanıyor" />}><DesktopAssistantPanel /></Suspense>
  }

  if (session.mode === 'api' && session.status === 'bootstrapping') {
    return <div className="login-screen"><LoadingState label="Oturum doğrulanıyor" /></div>
  }
  if (session.mode === 'api' && session.status !== 'authenticated') {
    return <LoginPage />
  }

  return (
    <AppShell
      collapsed={props.collapsed}
      theme={props.theme}
      onMenuToggle={props.onMenuToggle}
      onThemeToggle={props.onThemeToggle}
    >
      <Suspense fallback={<LoadingState label="Görünüm hazırlanıyor" />}>
        <UserDirectorySync />
        {session.mode === 'api' && <TrackingPopup />}
        <AppRoutes theme={props.theme} collapsed={props.collapsed} onThemeChange={props.onThemeChange} onSidebarChange={props.onSidebarChange} />
      </Suspense>
    </AppShell>
  )
}

export function App() {
  const [persistenceFailed, setPersistenceFailed] = useState(false)
  useEffect(() => {
    const notify = () => setPersistenceFailed(true)
    window.addEventListener(PERSISTENCE_ERROR_EVENT, notify)
    return () => window.removeEventListener(PERSISTENCE_ERROR_EVENT, notify)
  }, [])
  const [theme, setTheme] = usePersistentState<'light' | 'dark'>('hasarbotu-theme', 'light')
  const [collapsed, setCollapsed] = usePersistentState('hasarbotu-sidebar-collapsed', false)

  return (
    <ErrorBoundary>
      <div data-theme={theme} data-density="compact" className="theme-root">
        {persistenceFailed && <p role="alert">Ayarlar bu cihazda saklanamadı. Değişiklikler yalnız bu oturumda geçerli.</p>}
        <BrowserRouter>
          <SessionProvider>
            <AssistantAppearanceProvider>
              <AppGate
                theme={theme}
                collapsed={collapsed}
                onThemeChange={setTheme}
                onSidebarChange={setCollapsed}
                onMenuToggle={() => setCollapsed((value) => !value)}
                onThemeToggle={() => setTheme((value) => value === 'light' ? 'dark' : 'light')}
              />
            </AssistantAppearanceProvider>
          </SessionProvider>
        </BrowserRouter>
      </div>
    </ErrorBoundary>
  )
}
