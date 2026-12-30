import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosHeaders } from 'axios'
import { MemoryRouter } from 'react-router-dom'
import LoginPage from './Login'
import RegisterPage from './Register'
import ForgotPasswordPage from './ForgotPassword'
import PendingPage from './Pending'
import SettingsPage from './Settings'
import Navbar from '../components/shared/Navbar'
import { ThemeProvider } from '../context/ThemeContext'
import { authAPI } from '../api/api'
import { useAuth } from '../context/AuthContext'

vi.mock('../context/AuthContext', () => ({ useAuth: vi.fn() }))
vi.mock('../api/api', () => ({
  authAPI: {
    login: vi.fn(),
    register: vi.fn(),
    changePassword: vi.fn(),
    me: vi.fn(),
  },
}))
vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
}))

const mockedUseAuth = vi.mocked(useAuth)
const mockedAuthAPI = vi.mocked(authAPI)
const mockSaveUser = vi.fn((u) => ({
  id: u.id,
  email: u.email,
  role: u.role,
  full_name: u.full_name,
}))
const mockLogout = vi.fn(async () => {})

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  mockedUseAuth.mockReturnValue({
    user: { id: 1, email: 'ada@example.com', role: 'aspirant', full_name: 'Ada Lovelace' },
    loading: false,
    saveUser: mockSaveUser,
    logout: mockLogout,
    sessionExpired: false,
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

function wrap(node: React.ReactElement, route = '/') {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[route]}>{node}</MemoryRouter>
    </ThemeProvider>,
  )
}

describe('Phase 3A auth forms, self-service, and admin preview nav', () => {
  it('shows persistent inline error and aria-invalid on failed login without autoFocus or dot placeholder', async () => {
    mockedAuthAPI.login.mockRejectedValueOnce({
      response: { data: { detail: 'Invalid email or password' } },
    })

    wrap(<LoginPage />, '/login')
    const emailInput = screen.getByLabelText('Email address')
    const passwordInput = screen.getByLabelText('Password')

    expect(passwordInput).toHaveAttribute('placeholder', 'Enter your password')
    expect(document.activeElement).not.toBe(emailInput)

    fireEvent.change(emailInput, { target: { value: 'ada@example.com' } })
    fireEvent.change(passwordInput, { target: { value: 'wrongpass' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Invalid email or password')
    })
    expect(emailInput).toHaveAttribute('aria-invalid', 'true')
    expect(passwordInput).toHaveAttribute('aria-invalid', 'true')
    expect(passwordInput).toHaveAttribute('aria-describedby', 'login-error')
  })

  it('shows live password rules and strength meter on RegisterPage', () => {
    wrap(<RegisterPage />, '/register')
    const emailInput = screen.getByLabelText('Email address')
    const passwordInput = screen.getByLabelText('Password')

    expect(document.activeElement).not.toBe(screen.getByLabelText('Full name'))

    fireEvent.change(emailInput, { target: { value: 'ada_student@example.com' } })
    fireEvent.change(passwordInput, { target: { value: 'abc' } })
    expect(screen.getByText('Too weak')).toBeInTheDocument()

    fireEvent.change(passwordInput, { target: { value: 'Strong#Key2026!' } })
    expect(screen.getByText('Strong')).toBeInTheDocument()
  })

  it('displays support email on ForgotPassword when VITE_SUPPORT_EMAIL is set and fallback when unset', () => {
    vi.stubEnv('VITE_SUPPORT_EMAIL', '')
    const first = wrap(<ForgotPasswordPage />, '/forgot-password')
    expect(screen.getByText(/Reach out to your cohort administrator/i)).toBeInTheDocument()
    first.unmount()

    vi.stubEnv('VITE_SUPPORT_EMAIL', 'support@gateprep.test')
    wrap(<ForgotPasswordPage />, '/forgot-password')
    expect(screen.getByRole('link', { name: 'support@gateprep.test' })).toHaveAttribute(
      'href',
      expect.stringContaining('mailto:support@gateprep.test'),
    )
  })

  it('lets pending users re-check approval status and shows support contact fallback', async () => {
    mockedUseAuth.mockReturnValue({
      user: { id: 3, email: 'pending@example.com', role: 'user', full_name: 'Pending Student' },
      loading: false,
      saveUser: mockSaveUser,
      logout: mockLogout,
      sessionExpired: false,
    })
    mockedAuthAPI.me.mockResolvedValueOnce({
      data: {
        id: 3,
        email: 'pending@example.com',
        role: 'user',
        full_name: 'Pending Student',
        is_active: true,
        profile_photo: null,
        created_at: '2026-01-01T00:00:00Z',
      },
      status: 200,
      statusText: 'OK',
      headers: {},
      config: { headers: new AxiosHeaders() },
    })

    wrap(<PendingPage />, '/pending')
    fireEvent.click(screen.getByRole('button', { name: 'Check status' }))

    await waitFor(() => {
      expect(mockedAuthAPI.me).toHaveBeenCalledTimes(1)
      expect(screen.getByRole('status')).toHaveTextContent('Still awaiting approval')
    })
  })

  it('guides pending users to sign in again when /auth/me returns 401 after role approval', async () => {
    mockedUseAuth.mockReturnValue({
      user: { id: 3, email: 'pending@example.com', role: 'user', full_name: 'Pending Student' },
      loading: false,
      saveUser: mockSaveUser,
      logout: mockLogout,
      sessionExpired: false,
    })
    mockedAuthAPI.me.mockRejectedValueOnce({ response: { status: 401 } })

    wrap(<PendingPage />, '/pending')
    expect(screen.getByText(/signing in again activates access/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Check status' }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/approval status may have changed/i)
    })
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument()
  })

  it('keeps Navbar scoped to /pending for unapproved users without aspirant links', () => {
    mockedUseAuth.mockReturnValue({
      user: { id: 3, email: 'pending@example.com', role: 'user', full_name: 'Pending Student' },
      loading: false,
      saveUser: mockSaveUser,
      logout: mockLogout,
      sessionExpired: false,
    })

    wrap(<Navbar />, '/settings')
    expect(screen.getByRole('link', { name: 'GATEPrep' })).toHaveAttribute('href', '/pending')
    expect(screen.getByRole('link', { name: 'Approval Status' })).toHaveAttribute('href', '/pending')
    expect(screen.queryByRole('link', { name: 'Tests' })).not.toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Mobile Navigation' })).not.toBeInTheDocument()
  })

  it('submits password change on SettingsPage and shows inline validation/success states', async () => {
    mockedAuthAPI.changePassword.mockResolvedValueOnce({
      data: { message: 'Password updated successfully.' },
      status: 200,
      statusText: 'OK',
      headers: {},
      config: { headers: new AxiosHeaders() },
    })

    wrap(<SettingsPage />, '/settings')
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'OldPass#2026!' } })
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'FreshKey#2026!' } })
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'Mismatch#1!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Update password' }))

    expect(screen.getByText('Passwords do not match.')).toBeInTheDocument()
    expect(mockedAuthAPI.changePassword).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'FreshKey#2026!' } })
    fireEvent.click(screen.getByRole('button', { name: 'Update password' }))

    await waitFor(() => {
      expect(mockedAuthAPI.changePassword).toHaveBeenCalledWith({
        current_password: 'OldPass#2026!',
        new_password: 'FreshKey#2026!',
      })
      expect(screen.getByRole('status')).toHaveTextContent('Password updated successfully.')
    })
  })

  it('shows Student View for admins on /admin and Back to Admin on aspirant pages plus Settings link', () => {
    mockedUseAuth.mockReturnValue({
      user: { id: 2, email: 'admin@example.com', role: 'admin', full_name: 'Admin User' },
      loading: false,
      saveUser: mockSaveUser,
      logout: mockLogout,
      sessionExpired: false,
    })

    const adminView = wrap(<Navbar />, '/admin')
    for (const link of screen.getAllByRole('link', { name: 'Student View' })) {
      expect(link).toHaveAttribute('href', '/dashboard')
    }
    expect(screen.getByRole('link', { name: 'Account settings' })).toHaveAttribute('href', '/settings')
    adminView.unmount()

    wrap(<Navbar />, '/dashboard')
    for (const link of screen.getAllByRole('link', { name: 'Back to Admin' })) {
      expect(link).toHaveAttribute('href', '/admin')
    }
  })
})
