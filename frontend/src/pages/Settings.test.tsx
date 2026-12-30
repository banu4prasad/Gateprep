import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AxiosHeaders } from 'axios'
import { MemoryRouter } from 'react-router-dom'
import SettingsPage from './Settings'
import { ThemeProvider } from '../context/ThemeContext'
import { authAPI } from '../api/api'
import { useAuth } from '../context/AuthContext'

vi.mock('../context/AuthContext', () => ({ useAuth: vi.fn() }))
vi.mock('../api/api', () => ({
  authAPI: {
    changePassword: vi.fn(),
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
    user: { id: 1, email: 'ada@example.com', role: 'aspirant', full_name: 'Ada Lovelace' },
    loading: false,
    saveUser: vi.fn((u) => ({ id: u.id, email: u.email, role: u.role, full_name: u.full_name })),
    logout: vi.fn(async () => {}),
    sessionExpired: false,
  })
})

afterEach(() => {
  cleanup()
})

describe('SettingsPage', () => {
  it('submits password change and shows inline validation and success states', async () => {
    mockedAuthAPI.changePassword.mockResolvedValueOnce({
      data: { message: 'Password updated successfully.' },
      status: 200,
      statusText: 'OK',
      headers: {},
      config: { headers: new AxiosHeaders() },
    })

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/settings']}>
          <SettingsPage />
        </MemoryRouter>
      </ThemeProvider>,
    )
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
})
