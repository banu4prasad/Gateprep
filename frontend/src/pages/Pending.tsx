import { useState } from 'react'
import type { CSSProperties } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import axios from 'axios'
import { useAuth } from '../context/AuthContext'
import { authAPI } from '../api/api'
import Logo from '../components/shared/Logo'
import Spinner from '../components/shared/Spinner'
import ThemeToggle from '../components/shared/ThemeToggle'
import { getAuthenticatedHome } from '../components/shared/ProtectedRoute'
import { Button } from '../components/ui/button'
import { Card, CardContent } from '../components/ui/card'
import { Clock, LogOut, Mail, RefreshCw } from 'lucide-react'

function isUnauthorizedError(err: unknown): boolean {
  if (axios.isAxiosError(err)) {
    return err.response?.status === 401
  }
  if (err && typeof err === 'object' && 'response' in err) {
    const response = err.response
    return (
      response !== null &&
      typeof response === 'object' &&
      'status' in response &&
      response.status === 401
    )
  }
  return false
}

export default function PendingPage() {
  const { user, saveUser, logout } = useAuth()
  const navigate = useNavigate()
  const [checking, setChecking] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [needsReLogin, setNeedsReLogin] = useState(false)
  const cardStyle: CSSProperties & { [key: `--${string}`]: string } = { '--card-spacing': '1.5rem' }
  const supportEmail = import.meta.env.VITE_SUPPORT_EMAIL?.trim() || ''

  const checkStatus = async () => {
    setChecking(true)
    setStatusMessage(null)
    setNeedsReLogin(false)
    try {
      const response = await authAPI.me()
      const refreshed = saveUser(response.data)
      if (refreshed.role === 'admin' || refreshed.role === 'aspirant') {
        navigate(getAuthenticatedHome(refreshed.role), { replace: true })
        return
      }
      setStatusMessage('Still awaiting approval. Check back shortly.')
    } catch (err: unknown) {
      if (isUnauthorizedError(err)) {
        setNeedsReLogin(true)
        setStatusMessage(
          'Your session has been refreshed or revoked — your approval status may have changed. Please sign in again to activate access.'
        )
        return
      }
      setStatusMessage('Could not check status right now. Please try again.')
    } finally {
      setChecking(false)
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground transition-colors duration-200">
      <header className="flex items-center justify-between px-4 sm:px-6 h-14 border-b border-border bg-card/60 backdrop-blur-sm">
        <div className="flex items-center gap-2">
          <Logo size="md" />
          <span className="font-bold text-lg text-foreground">GATEPrep</span>
        </div>
        <ThemeToggle className="border border-border bg-card" />
      </header>

      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <Card
          className="w-full max-w-md animate-slide-up border-border shadow-sm text-center"
          style={cardStyle}
        >
          <CardContent>
            <div className="flex flex-col items-center">
              <div className="size-16 rounded-2xl bg-[var(--warning-text)]/10 border border-[var(--warning-text)]/20 flex items-center justify-center mb-6">
                <Clock size={28} className="text-warning-text" aria-hidden="true" />
              </div>
              <h1 className="text-2xl font-bold mb-3 text-card-foreground">Awaiting Approval</h1>
              <p className="leading-relaxed mb-2 text-muted-foreground">
                Hey <span className="text-foreground font-medium">{user?.full_name}</span>, your account is pending admin approval.
              </p>
              <p className="text-sm mb-5 text-muted-foreground">
                Once approved as an aspirant, signing in again activates access to all tests and results.
              </p>

              <div className="w-full rounded-md border border-border bg-muted/40 p-3.5 text-left text-xs text-muted-foreground mb-5 space-y-1.5">
                <p className="font-medium text-foreground flex items-center gap-1.5">
                  <Mail size={13} className="text-primary" aria-hidden="true" />
                  Need approval faster?
                </p>
                {supportEmail ? (
                  <p>
                    Contact{' '}
                    <a
                      href={`mailto:${supportEmail}?subject=GATEPrep%20Account%20Approval`}
                      className="text-primary hover:underline break-all"
                    >
                      {supportEmail}
                    </a>{' '}
                    with your registered email ({user?.email}).
                  </p>
                ) : (
                  <p>
                    Reach out to your cohort administrator or instructor with your registered email ({user?.email}).
                  </p>
                )}
              </div>

              {statusMessage && (
                <p
                  role={needsReLogin ? 'alert' : 'status'}
                  aria-live="polite"
                  className={
                    needsReLogin
                      ? 'text-xs text-primary bg-primary/10 border border-primary/25 rounded-md px-3 py-2 mb-4 w-full'
                      : 'text-xs text-muted-foreground mb-4'
                  }
                >
                  {statusMessage}
                </p>
              )}

              <div className="flex flex-col sm:flex-row gap-2.5 w-full justify-center">
                {needsReLogin ? (
                  <Button onClick={logout} className="gap-2">
                    <LogOut size={16} aria-hidden="true" /> Sign in again
                  </Button>
                ) : (
                  <>
                    <Button onClick={checkStatus} disabled={checking} className="gap-2">
                      {checking ? <Spinner size={15} /> : <RefreshCw size={15} aria-hidden="true" />}
                      {checking ? 'Checking...' : 'Check status'}
                    </Button>
                    <Button onClick={logout} variant="outline" className="gap-2 rounded-md bg-[var(--bg-panel)] text-foreground shadow-sm hover:bg-[var(--bg-panel)]/90">
                      <LogOut size={16} aria-hidden="true" /> Sign out
                    </Button>
                  </>
                )}
              </div>

              <Link to="/settings" className="mt-4 text-xs text-primary hover:underline">
                Update account password
              </Link>
            </div>
          </CardContent>
        </Card>
      </main>
    </div>
  )
}
