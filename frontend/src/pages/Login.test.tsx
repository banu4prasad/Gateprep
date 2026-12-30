import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import LoginPage from './Login'
import { ThemeProvider } from '../context/ThemeContext'
import { authAPI } from '../api/api'
import { useAuth } from '../context/AuthContext'

vi.mock('../context/AuthContext', () => ({ useAuth: vi.fn() }))
vi.mock('../api/api', () => ({
  authAPI: {
    login: vi.fn(),
  },
}))
vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
}))

const mockedUseAuth = vi.mocked(useAuth)
const mockedAuthAPI = vi.mocked(authAPI)

beforeEach(() => {
  vi.clearAllMocks()
  mockedUseAuth.mockReturnValue({
    user: null,
    loading: false,
    saveUser: vi.fn((u) => ({ id: u.id, email: u.email, role: u.role, full_name: u.full_name })),
    logout: vi.fn(async () => {}),
    sessionExpired: false,
  })
})

afterEach(() => {
  cleanup()
})

describe('LoginPage', () => {
  it('shows persistent inline error and aria-invalid on failed login without autoFocus or dot placeholder', async () => {
    mockedAuthAPI.login.mockRejectedValueOnce({
      response: { data: { detail: 'Invalid email or password' } },
    })

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/login']}>
          <LoginPage />
        </MemoryRouter>
      </ThemeProvider>,
    )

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
})
