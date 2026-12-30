import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosHeaders } from 'axios'
import { MemoryRouter } from 'react-router-dom'
import PendingPage from './Pending'
import { ThemeProvider } from '../context/ThemeContext'
import { authAPI } from '../api/api'
import { useAuth } from '../context/AuthContext'

vi.mock('../context/AuthContext', () => ({ useAuth: vi.fn() }))
vi.mock('../api/api', () => ({
  authAPI: {
    me: vi.fn(),
  },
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
  mockedUseAuth.mockReturnValue({
    user: { id: 3, email: 'pending@example.com', role: 'user', full_name: 'Pending Student' },
    loading: false,
    saveUser: mockSaveUser,
    logout: mockLogout,
    sessionExpired: false,
  })
})

afterEach(() => {
  cleanup()
})

describe('PendingPage', () => {
  it('lets pending users re-check approval status and shows support contact fallback', async () => {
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

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/pending']}>
          <PendingPage />
        </MemoryRouter>
      </ThemeProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Check status' }))

    await waitFor(() => {
      expect(mockedAuthAPI.me).toHaveBeenCalledTimes(1)
      expect(screen.getByRole('status')).toHaveTextContent('Still awaiting approval')
    })
  })

  it('guides pending users to sign in again when /auth/me returns 401 after role approval', async () => {
    mockedAuthAPI.me.mockRejectedValueOnce({ response: { status: 401 } })

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/pending']}>
          <PendingPage />
        </MemoryRouter>
      </ThemeProvider>,
    )
    expect(screen.getByText(/signing in again activates access/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Check status' }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/approval status may have changed/i)
    })
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument()
  })
})
