import { useState } from 'react'
import type { ChangeEvent, ReactElement, SubmitEvent } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import { ArrowLeft, CheckCircle2, Eye, EyeOff, KeyRound, User as UserIcon } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { authAPI } from '../api/api'
import { getApiErrorDetail } from '../lib/apiError'
import { MAX_BCRYPT_BYTES, getUtf8ByteLength } from '../utils/passwordStrength'
import Layout from '../components/shared/Layout'
import Logo from '../components/shared/Logo'
import ThemeToggle from '../components/shared/ThemeToggle'
import Spinner from '../components/shared/Spinner'
import PasswordRules from '../components/shared/PasswordRules'
import { getAuthenticatedHome } from '../components/shared/ProtectedRoute'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'

interface PasswordFormState {
  currentPassword: string
  newPassword: string
  confirmPassword: string
}

interface PasswordFieldErrors {
  currentPassword?: string
  newPassword?: string
  confirmPassword?: string
  form?: string
}

/** Account settings page with profile summary and self-service password change. */
export default function SettingsPage(): ReactElement {
  const { user } = useAuth()
  const [form, setForm] = useState<PasswordFormState>({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  })
  const [showCurrent, setShowCurrent] = useState(false)
  const [showNew, setShowNew] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<PasswordFieldErrors>({})
  const [successMessage, setSuccessMessage] = useState<string | null>(null)

  const hasAppNav = Boolean(user && ['admin', 'aspirant'].includes(user.role))
  const backPath = user ? getAuthenticatedHome(user.role) : '/login'

  const updateField = (key: keyof PasswordFormState) => (event: ChangeEvent<HTMLInputElement>): void => {
    const value = event.target.value
    setForm(current => ({ ...current, [key]: value }))
    setSuccessMessage(null)
    setErrors(current => ({ ...current, [key]: undefined, form: undefined }))
  }

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setSuccessMessage(null)

    const nextErrors: PasswordFieldErrors = {}
    if (!form.currentPassword) {
      nextErrors.currentPassword = 'Enter your current password.'
    } else if (getUtf8ByteLength(form.currentPassword) > MAX_BCRYPT_BYTES) {
      nextErrors.currentPassword = `Password must be at most ${MAX_BCRYPT_BYTES} UTF-8 bytes.`
    }

    if (form.newPassword.length < 8) {
      nextErrors.newPassword = 'New password must be at least 8 characters.'
    } else if (getUtf8ByteLength(form.newPassword) > MAX_BCRYPT_BYTES) {
      nextErrors.newPassword = `New password must be at most ${MAX_BCRYPT_BYTES} UTF-8 bytes.`
    } else if (form.currentPassword && form.newPassword === form.currentPassword) {
      nextErrors.newPassword = 'New password must be different from your current password.'
    }

    if (form.newPassword !== form.confirmPassword) {
      nextErrors.confirmPassword = 'Passwords do not match.'
    }

    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors)
      return
    }

    setErrors({})
    setSaving(true)
    try {
      const response = await authAPI.changePassword({
        current_password: form.currentPassword,
        new_password: form.newPassword,
      })
      const message = response.data.message || 'Password updated successfully.'
      setForm({ currentPassword: '', newPassword: '', confirmPassword: '' })
      setSuccessMessage(message)
      toast.success(message)
    } catch (err: unknown) {
      const detail = getApiErrorDetail(err) || 'Could not update password. Please try again.'
      const lowered = detail.toLowerCase()
      if (lowered.includes('current password')) {
        setErrors({ currentPassword: detail, form: detail })
      } else {
        setErrors({ newPassword: detail, form: detail })
      }
      toast.error(detail)
    } finally {
      setSaving(false)
    }
  }

  const content = (
    <div className="max-w-2xl mx-auto space-y-6 animate-fade-in">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Account Settings</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Review your account details and update your password.
          </p>
        </div>
        <Link
          to={backPath}
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground whitespace-nowrap"
        >
          <ArrowLeft size={15} aria-hidden="true" />
          Back
        </Link>
      </div>

      <Card className="border-border">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <UserIcon size={16} className="text-primary" aria-hidden="true" />
            Profile
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-muted-foreground">Name</span>
            <span className="font-medium text-foreground">{user?.full_name || '—'}</span>
          </div>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-muted-foreground">Email</span>
            <span className="font-medium text-foreground break-all">{user?.email || '—'}</span>
          </div>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-muted-foreground">Role</span>
            <Badge variant="outline" className="capitalize border-border text-foreground">
              {user?.role || 'user'}
            </Badge>
          </div>
        </CardContent>
      </Card>

      <Card className="border-border">
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <KeyRound size={16} className="text-primary" aria-hidden="true" />
            Change Password
          </CardTitle>
          <CardDescription>
            Updating your password keeps this device signed in and signs out all other active sessions.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-4">
            {errors.form && (
              <div
                role="alert"
                className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                {errors.form}
              </div>
            )}

            {successMessage && (
              <div
                role="status"
                aria-live="polite"
                className="flex items-center gap-2 rounded-md border border-[var(--success-text)]/30 bg-[var(--success-text)]/10 px-3 py-2 text-sm text-success-text"
              >
                <CheckCircle2 size={16} aria-hidden="true" />
                <span>{successMessage} Other active sessions have been signed out.</span>
              </div>
            )}

            <div className="flex flex-col gap-2">
              <Label htmlFor="current_password" className="text-muted-foreground">Current password</Label>
              <div className="relative">
                <Input
                  id="current_password"
                  name="current_password"
                  type={showCurrent ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={form.currentPassword}
                  onChange={updateField('currentPassword')}
                  aria-invalid={Boolean(errors.currentPassword)}
                  aria-describedby={errors.currentPassword ? 'current-password-error' : undefined}
                  placeholder="Enter your current password"
                  className="h-11 rounded-md bg-card px-4 pr-11 text-sm shadow-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowCurrent(s => !s)}
                  aria-label="Toggle current password visibility"
                  aria-pressed={showCurrent}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-muted-foreground transition-colors hover:text-primary"
                >
                  {showCurrent ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                </button>
              </div>
              {errors.currentPassword && (
                <p id="current-password-error" className="text-xs text-destructive">
                  {errors.currentPassword}
                </p>
              )}
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="new_password" className="text-muted-foreground">New password</Label>
              <div className="relative">
                <Input
                  id="new_password"
                  name="new_password"
                  type={showNew ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  value={form.newPassword}
                  onChange={updateField('newPassword')}
                  aria-invalid={Boolean(errors.newPassword)}
                  aria-describedby={errors.newPassword ? 'new-password-error new-password-rules' : 'new-password-rules'}
                  placeholder="Min. 8 characters"
                  className="h-11 rounded-md bg-card px-4 pr-11 text-sm shadow-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowNew(s => !s)}
                  aria-label="Toggle new password visibility"
                  aria-pressed={showNew}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-muted-foreground transition-colors hover:text-primary"
                >
                  {showNew ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                </button>
              </div>
              {errors.newPassword && (
                <p id="new-password-error" className="text-xs text-destructive">
                  {errors.newPassword}
                </p>
              )}
              <PasswordRules id="new-password-rules" password={form.newPassword} email={user?.email} />
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="confirm_password" className="text-muted-foreground">Confirm new password</Label>
              <div className="relative">
                <Input
                  id="confirm_password"
                  name="confirm_password"
                  type={showConfirm ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  value={form.confirmPassword}
                  onChange={updateField('confirmPassword')}
                  aria-invalid={Boolean(errors.confirmPassword)}
                  aria-describedby={errors.confirmPassword ? 'confirm-password-error' : undefined}
                  placeholder="Re-enter new password"
                  className="h-11 rounded-md bg-card px-4 pr-11 text-sm shadow-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirm(s => !s)}
                  aria-label="Toggle confirm new password visibility"
                  aria-pressed={showConfirm}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-muted-foreground transition-colors hover:text-primary"
                >
                  {showConfirm ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                </button>
              </div>
              {errors.confirmPassword && (
                <p id="confirm-password-error" className="text-xs text-destructive">
                  {errors.confirmPassword}
                </p>
              )}
            </div>

            <Button type="submit" disabled={saving} className="mt-1 h-11 w-full sm:w-auto sm:self-start gap-2 px-5">
              {saving ? <Spinner size={16} /> : <KeyRound size={16} aria-hidden="true" />}
              {saving ? 'Updating password...' : 'Update password'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  )

  if (hasAppNav) {
    return <Layout>{content}</Layout>
  }

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground transition-colors duration-200">
      <header className="flex items-center justify-between px-4 sm:px-6 h-14 border-b border-border bg-card/60 backdrop-blur-sm">
        <Link to={backPath} className="flex items-center gap-2">
          <Logo size="sm" />
          <span className="font-bold text-foreground text-sm">GATEPrep</span>
        </Link>
        <ThemeToggle className="border border-border bg-card" />
      </header>
      <main className="flex-1 px-4 py-6">{content}</main>
    </div>
  )
}
