import { useState } from 'react'
import type { ChangeEvent, SubmitEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { authAPI } from '../api/api'
import { getApiErrorDetail } from '../lib/apiError'
import toast from 'react-hot-toast'
import AuthLayout from '../components/shared/AuthLayout'
import PasswordRules from '../components/shared/PasswordRules'
import Spinner from '../components/shared/Spinner'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Label } from '../components/ui/label'
import { MAX_BCRYPT_BYTES, getUtf8ByteLength } from '../utils/passwordStrength'
import { Eye, EyeOff, UserPlus } from 'lucide-react'

interface RegisterForm {
  email: string
  full_name: string
  password: string
  confirm: string
}

interface RegisterFieldErrors {
  email?: string
  password?: string
  confirm?: string
  form?: string
}

export default function RegisterPage() {
  const { saveUser } = useAuth()
  const navigate = useNavigate()
  const [form, setForm] = useState<RegisterForm>({ email: '', full_name: '', password: '', confirm: '' })
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [loading, setLoading] = useState(false)
  const [errors, setErrors] = useState<RegisterFieldErrors>({})

  const handle = (key: keyof RegisterForm) => (event: ChangeEvent<HTMLInputElement>): void => {
    setForm(formState => ({ ...formState, [key]: event.target.value }))
    setErrors(current => ({
      ...current,
      [key === 'full_name' ? 'form' : key]: undefined,
      form: undefined,
    }))
  }

  const submit = async (event: SubmitEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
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
      const res = await authAPI.register({
        email: form.email,
        full_name: form.full_name,
        password: form.password
      })
      const user = saveUser(res.data)
      toast.success('Account created!')
      if (user.role === 'admin') navigate('/admin', { replace: true })
      else navigate('/pending', { replace: true })
    } catch (err: unknown) {
      const errMsg = getApiErrorDetail(err) || 'Registration failed'
      const lowered = errMsg.toLowerCase()
      if (lowered.includes('password')) {
        setErrors({ password: errMsg, form: errMsg })
      } else if (lowered.includes('email')) {
        setErrors({ email: errMsg, form: errMsg })
      } else {
        setErrors({ form: errMsg })
      }
      toast.error(errMsg)
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthLayout
      title="Create account"
      subtitle="Fill in your details to get started"
      footer={
        <p className="text-center mt-4 text-sm text-muted-foreground">
          Already have an account?{' '}
          <Link to="/login" className="text-primary hover:underline font-medium">
            Sign in
          </Link>
        </p>
      }
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        {errors.form && (
          <div
            id="register-error"
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {errors.form}
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="full_name" className="text-muted-foreground">Full name</Label>
          <Input
            id="full_name"
            name="full_name"
            type="text"
            autoComplete="name"
            required
            value={form.full_name}
            onChange={handle('full_name')}
            placeholder="Rahul Sharma"
            className="h-11 rounded-md bg-card px-4 text-sm shadow-sm"
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="email" className="text-muted-foreground">Email address</Label>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            spellCheck={false}
            autoCapitalize="none"
            required
            value={form.email}
            onChange={handle('email')}
            aria-invalid={Boolean(errors.email)}
            aria-describedby={errors.email ? 'register-email-error' : undefined}
            placeholder="you@example.com"
            className="h-11 rounded-md bg-card px-4 text-sm shadow-sm"
          />
          {errors.email && (
            <p id="register-email-error" className="text-xs text-destructive">{errors.email}</p>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="password" className="text-muted-foreground">Password</Label>
          <div className="relative">
            <Input
              id="password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              required
              value={form.password}
              onChange={handle('password')}
              aria-invalid={Boolean(errors.password)}
              aria-describedby={errors.password ? 'register-password-error register-password-rules' : 'register-password-rules'}
              placeholder="Min. 8 characters"
              className="h-11 rounded-md bg-card px-4 pr-11 text-sm shadow-sm"
            />
            <button
              type="button"
              onClick={() => setShowPassword(s => !s)}
              aria-label="Toggle password visibility"
              aria-pressed={showPassword}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-muted-foreground transition-colors hover:text-primary"
            >
              {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>
          </div>
          {errors.password && (
            <p id="register-password-error" className="text-xs text-destructive">{errors.password}</p>
          )}
          <PasswordRules id="register-password-rules" password={form.password} email={form.email} />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="confirm" className="text-muted-foreground">Confirm password</Label>
          <div className="relative">
            <Input
              id="confirm"
              name="confirm"
              type={showConfirm ? 'text' : 'password'}
              autoComplete="new-password"
              required
              value={form.confirm}
              onChange={handle('confirm')}
              aria-invalid={Boolean(errors.confirm)}
              aria-describedby={errors.confirm ? 'register-confirm-error' : undefined}
              placeholder="Re-enter password"
              className="h-11 rounded-md bg-card px-4 pr-11 text-sm shadow-sm"
            />
            <button
              type="button"
              onClick={() => setShowConfirm(s => !s)}
              aria-label="Toggle confirm password visibility"
              aria-pressed={showConfirm}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-muted-foreground transition-colors hover:text-primary"
            >
              {showConfirm ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>
          </div>
          {errors.confirm && (
            <p id="register-confirm-error" className="text-xs text-destructive">{errors.confirm}</p>
          )}
        </div>

        <Button
          type="submit"
          disabled={loading}
          className="mt-1 h-11 w-full rounded-md px-5 gap-2 shadow-sm"
        >
          {loading ? <Spinner size={18} /> : <UserPlus size={18} aria-hidden="true" />}
          {loading ? 'Creating account...' : 'Create account'}
        </Button>
      </form>
    </AuthLayout>
  )
}
