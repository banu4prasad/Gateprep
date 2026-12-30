import { useEffect, useState } from 'react'
import type { ChangeEvent, CSSProperties, SubmitEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { ArrowLeft, Eye, EyeOff, KeyRound } from 'lucide-react'
import { authAPI } from '../api/api'
import { getApiErrorDetail } from '../lib/apiError'
import Spinner from '../components/shared/Spinner'
import Logo from '../components/shared/Logo'
import ThemeToggle from '../components/shared/ThemeToggle'
import PasswordRules from '../components/shared/PasswordRules'
import { MAX_BCRYPT_BYTES, getUtf8ByteLength } from '../utils/passwordStrength'
import { Button } from '../components/ui/button'
import { Card, CardContent } from '../components/ui/card'
import { Input } from '../components/ui/input'
import { Label } from '../components/ui/label'

function readTokenFromHash(): string {
  const hash = window.location.hash.replace(/^#/, '')
  if (!hash) return ''
  return new URLSearchParams(hash).get('token')?.trim() || ''
}

interface ResetFieldErrors {
  password?: string
  confirm?: string
  form?: string
}

export default function ResetPasswordPage() {
  const navigate = useNavigate()
  const [token] = useState<string>(() => readTokenFromHash())

  useEffect(() => {
    if (window.location.hash) {
      window.history.replaceState(null, '', window.location.pathname)
    }
  }, [])
  const [form, setForm] = useState<{ password: string; confirm: string }>({ password: '', confirm: '' })
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [loading, setLoading] = useState(false)
  const [errors, setErrors] = useState<ResetFieldErrors>({})
  const cardStyle: CSSProperties & { [key: `--${string}`]: string } = { '--card-spacing': '1.5rem' }

  const handle = (key: 'password' | 'confirm') => (event: ChangeEvent<HTMLInputElement>): void => {
    setForm(formState => ({ ...formState, [key]: event.target.value }))
    setErrors(current => ({ ...current, [key]: undefined, form: undefined }))
  }

  const submit = async (event: SubmitEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!token) {
      const msg = 'Invalid reset link'
      setErrors({ form: msg })
      toast.error(msg)
      return
    }
    if (form.password !== form.confirm) {
      const msg = 'Passwords do not match'
      setErrors({ confirm: msg, form: msg })
      toast.error(msg)
      return
    }
    if (form.password.length < 8) {
      const msg = 'Password must be at least 8 characters'
      setErrors({ password: msg, form: msg })
      toast.error(msg)
      return
    }
    if (getUtf8ByteLength(form.password) > MAX_BCRYPT_BYTES) {
      const msg = `Password must be at most ${MAX_BCRYPT_BYTES} UTF-8 bytes`
      setErrors({ password: msg, form: msg })
      toast.error(msg)
      return
    }

    setErrors({})
    setLoading(true)
    try {
      await authAPI.resetPassword({ token, password: form.password })
      toast.success('Password updated. Sign in again.')
      navigate('/login', { replace: true })
    } catch (err: unknown) {
      const errMsg = getApiErrorDetail(err) || 'Password reset failed'
      setErrors({ password: errMsg, form: errMsg })
      toast.error(errMsg)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground transition-colors duration-200">
      <header className="flex items-center justify-between px-4 sm:px-6 h-14 border-b border-border bg-card/60 backdrop-blur-sm">
        <Link to="/login" className="flex items-center gap-2">
          <Logo size="md" />
          <span className="font-bold text-lg text-foreground">GATEPrep</span>
        </Link>
        <ThemeToggle className="border border-border bg-card" />
      </header>

      <main className="flex-1 flex items-center justify-center p-4">
        <div className="w-full max-w-md animate-slide-up">
          <h1 className="text-2xl font-bold mb-1 text-foreground">Reset password</h1>
          <p className="text-sm mb-6 text-muted-foreground">Choose a new password for your account</p>

          <Card className="border-border shadow-sm" style={cardStyle}>
            <CardContent>
            {!token ? (
              <div className="text-center">
                <p className="text-sm mb-5 text-muted-foreground">This reset link is invalid or has expired. Ask an administrator for a new link.</p>
                <Button
                  asChild
                  variant="outline"
                  className="w-full gap-2 rounded-md border-border bg-[var(--bg-panel)] text-foreground shadow-sm hover:bg-[var(--bg-panel)]/90"
                >
                  <Link to="/login">
                    <ArrowLeft size={15} aria-hidden="true" /> Back to sign in
                  </Link>
                </Button>
              </div>
            ) : (
              <form onSubmit={submit} className="flex flex-col gap-4">
                {errors.form && (
                  <div
                    id="reset-error"
                    role="alert"
                    className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                  >
                    {errors.form}
                  </div>
                )}

                <div className="flex flex-col gap-2">
                  <Label htmlFor="password" className="text-muted-foreground">New password</Label>
                  <div className="relative">
                    <Input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={form.password}
                      onChange={handle('password')}
                      aria-invalid={Boolean(errors.password)}
                      aria-describedby={errors.password ? 'reset-password-error reset-password-rules' : 'reset-password-rules'}
                      placeholder="Min. 8 characters"
                      className="h-11 rounded-md bg-card px-4 pr-11 text-sm shadow-sm"
                      autoComplete="new-password"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(s => !s)}
                      aria-label="Toggle new password visibility"
                      aria-pressed={showPassword}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-muted-foreground transition-colors hover:text-primary"
                    >
                      {showPassword ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                    </button>
                  </div>
                  {errors.password && (
                    <p id="reset-password-error" className="text-xs text-destructive">{errors.password}</p>
                  )}
                  <PasswordRules id="reset-password-rules" password={form.password} />
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="confirm" className="text-muted-foreground">Confirm password</Label>
                  <div className="relative">
                    <Input
                      id="confirm"
                      type={showConfirm ? 'text' : 'password'}
                      required
                      value={form.confirm}
                      onChange={handle('confirm')}
                      aria-invalid={Boolean(errors.confirm)}
                      aria-describedby={errors.confirm ? 'reset-confirm-error' : undefined}
                      placeholder="Re-enter password"
                      className="h-11 rounded-md bg-card px-4 pr-11 text-sm shadow-sm"
                      autoComplete="new-password"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirm(s => !s)}
                      aria-label="Toggle confirm password visibility"
                      aria-pressed={showConfirm}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-muted-foreground transition-colors hover:text-primary"
                    >
                      {showConfirm ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                    </button>
                  </div>
                  {errors.confirm && (
                    <p id="reset-confirm-error" className="text-xs text-destructive">{errors.confirm}</p>
                  )}
                </div>
                <Button
                  type="submit"
                  disabled={loading}
                  className="mt-2 h-11 w-full gap-2 rounded-md px-5 shadow-sm"
                >
                  {loading ? <Spinner size={15} /> : <KeyRound size={15} aria-hidden="true" />}
                  {loading ? 'Updating password...' : 'Update password'}
                </Button>
              </form>
            )}
            </CardContent>
          </Card>

          <p className="text-center mt-4 text-sm text-muted-foreground">
            Remember your password?{' '}
            <Link to="/login" className="text-primary hover:underline font-medium">Sign in</Link>
          </p>
        </div>
      </main>
    </div>
  )
}
