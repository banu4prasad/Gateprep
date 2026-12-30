import { lazy, Suspense, useEffect } from 'react'
import { SWRConfig } from 'swr'
import { Routes, Route, useLocation } from 'react-router-dom'
import { AuthProvider, useAuth } from './context/AuthContext'
import { ThemeProvider } from './context/ThemeContext'
import { ProtectedRoute, GuestRoute, HomeRedirect } from './components/shared/ProtectedRoute'
import { preloadKatex } from './components/shared/katexLoader'
import { getRouteTitle, useDocumentTitle } from './hooks/useDocumentTitle'
import Spinner from './components/shared/Spinner'
import Dashboard from './pages/Dashboard'
const LoginPage      = lazy(() => import('./pages/Login'))
const RegisterPage   = lazy(() => import('./pages/Register'))
const ForgotPassword   = lazy(() => import('./pages/ForgotPassword'))
const ResetPassword    = lazy(() => import('./pages/ResetPassword'))
const PendingPage      = lazy(() => import('./pages/Pending'))
const SettingsPage     = lazy(() => import('./pages/Settings'))
const NotFoundPage     = lazy(() => import('./pages/NotFound'))



const AdminDashboard   = lazy(() => import('./pages/AdminDashboard'))



const AdminUsers       = lazy(() => import('./pages/AdminUsers'))
const AdminTests       = lazy(() => import('./pages/AdminTests'))
const AdminTestDetail  = lazy(() => import('./pages/AdminTestDetail'))



const TestsPage        = lazy(() => import('./pages/Tests'))
const TestEngine       = lazy(() => import('./pages/TestEngine'))
const Result           = lazy(() => import('./pages/Result'))
const MyResults        = lazy(() => import('./pages/MyResults'))
const Leaderboard      = lazy(() => import('./pages/Leaderboard'))
const Bookmarks        = lazy(() => import('./pages/Bookmarks'))

// Stop SWR refetching every key on each tab focus (students switch tabs during
// exams). Deliberately NOT raising dedupingInterval: AuthContext clears the SWR
// cache on logout/session expiry but not SWR's dedupe markers, so a long
// interval would leave a re-login within that window with no data fetched.
const SWR_DEFAULTS = { revalidateOnFocus: false } as const

function KatexPreloader(): null {
  const { user } = useAuth()
  const shouldPreload = user !== null && (user.role === 'aspirant' || user.role === 'admin')

  useEffect(() => {
    if (!shouldPreload) return
    const preload = () => {
      preloadKatex().catch(() => {})
    }
    if (typeof window.requestIdleCallback === 'function') {
      const idleId = window.requestIdleCallback(preload, { timeout: 2000 })
      return () => window.cancelIdleCallback(idleId)
    }
    const timerId = window.setTimeout(preload, 200)
    return () => window.clearTimeout(timerId)
  }, [shouldPreload])

  return null
}

function RouteTitleManager(): null {
  const { pathname } = useLocation()
  useDocumentTitle(getRouteTitle(pathname))
  return null
}

export default function App() {
  return (
    <SWRConfig value={SWR_DEFAULTS}>
    <ThemeProvider>
      <AuthProvider>
        <RouteTitleManager />
        <KatexPreloader />
        <Suspense fallback={
          <div className="min-h-screen" style={{ background: 'var(--bg)' }}>
            <div className="h-14 border-b" style={{ borderColor: 'var(--border)', background: 'var(--bg-card)' }} />
            <div className="flex items-center justify-center" style={{ height: 'calc(100vh - 3.5rem)' }}>
              <Spinner size={32} />
            </div>
          </div>
        }>
          <Routes>
            <Route path="/" element={<HomeRedirect />} />

            {/* Public */}
            <Route path="/login"    element={<GuestRoute><LoginPage /></GuestRoute>} />
            <Route path="/register" element={<GuestRoute><RegisterPage /></GuestRoute>} />
            <Route path="/forgot-password" element={<GuestRoute><ForgotPassword /></GuestRoute>} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/pending"  element={<ProtectedRoute><PendingPage /></ProtectedRoute>} />
            <Route path="/settings" element={<ProtectedRoute><SettingsPage /></ProtectedRoute>} />

            {/* Admin */}
            <Route path="/admin"                   element={<ProtectedRoute role="admin"><AdminDashboard /></ProtectedRoute>} />
            <Route path="/admin/users"             element={<ProtectedRoute role="admin"><AdminUsers /></ProtectedRoute>} />
            <Route path="/admin/tests"             element={<ProtectedRoute role="admin"><AdminTests /></ProtectedRoute>} />
            <Route path="/admin/tests/:testId"     element={<ProtectedRoute role="admin"><AdminTestDetail /></ProtectedRoute>} />

            {/* Aspirant */}
            <Route path="/dashboard"               element={<ProtectedRoute role="aspirant"><Dashboard /></ProtectedRoute>} />
            <Route path="/tests"                   element={<ProtectedRoute role="aspirant"><TestsPage /></ProtectedRoute>} />
            <Route path="/tests/:testId"           element={<ProtectedRoute role="aspirant"><TestEngine /></ProtectedRoute>} />
            <Route path="/tests/:testId/leaderboard" element={<ProtectedRoute role="aspirant"><Leaderboard /></ProtectedRoute>} />
            <Route path="/results"                 element={<ProtectedRoute role="aspirant"><MyResults /></ProtectedRoute>} />
            <Route path="/results/:attemptId"      element={<ProtectedRoute><Result /></ProtectedRoute>} />
            <Route path="/bookmarks"               element={<ProtectedRoute role="aspirant"><Bookmarks /></ProtectedRoute>} />

            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </Suspense>
      </AuthProvider>
    </ThemeProvider>
    </SWRConfig>
  )
}
