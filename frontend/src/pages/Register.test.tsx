import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import RegisterPage from './Register'
import { ThemeProvider } from '../context/ThemeContext'
import { useAuth } from '../context/AuthContext'

vi.mock('../context/AuthContext', () => ({ useAuth: vi.fn() }))

const mockedUseAuth = vi.mocked(useAuth)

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

describe('RegisterPage', () => {
  it('shows live password rules and strength meter without autoFocus', () => {
    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/register']}>
          <RegisterPage />
        </MemoryRouter>
      </ThemeProvider>,
    )

    const emailInput = screen.getByLabelText('Email address')
    const passwordInput = screen.getByLabelText('Password')

    expect(document.activeElement).not.toBe(screen.getByLabelText('Full name'))

    fireEvent.change(emailInput, { target: { value: 'ada_student@example.com' } })
    fireEvent.change(passwordInput, { target: { value: 'abc' } })
    expect(screen.getByText('Too weak')).toBeInTheDocument()

    fireEvent.change(passwordInput, { target: { value: 'Strong#Key2026!' } })
    expect(screen.getByText('Strong')).toBeInTheDocument()
  })
})
