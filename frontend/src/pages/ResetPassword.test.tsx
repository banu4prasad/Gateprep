import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AxiosResponse } from 'axios'
import { AxiosHeaders } from 'axios'
import { MemoryRouter } from 'react-router-dom'
import ResetPasswordPage from './ResetPassword'
import { authAPI } from '../api/api'
import type { ResetPasswordResponse } from '../types/api'
import toast from 'react-hot-toast'

vi.mock('../api/api', () => ({
  authAPI: {
    resetPassword: vi.fn(),
  },
}))
vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
}))
vi.mock('../components/shared/Spinner', () => ({ default: () => null }))
vi.mock('../components/shared/Logo', () => ({ default: () => null }))
vi.mock('../components/shared/ThemeToggle', () => ({ default: () => null }))

const mockedAuthAPI = vi.mocked(authAPI)
const mockedToast = vi.mocked(toast)

beforeEach(() => {
  vi.clearAllMocks()
  window.history.replaceState(null, '', '/reset-password')
})

afterEach(() => {
  window.history.replaceState(null, '', '/')
  cleanup()
})

describe('ResetPasswordPage fragment token handling', () => {
  it('reads token from URL hash fragment and immediately clears the hash', async () => {
    const response: AxiosResponse<ResetPasswordResponse> = {
      data: { message: 'ok' },
      status: 200,
      statusText: 'OK',
      headers: {},
      config: { headers: new AxiosHeaders() },
    }
    mockedAuthAPI.resetPassword.mockResolvedValueOnce(response)
    window.history.replaceState(null, '', '/reset-password#token=frag-token-123')

    render(
      <MemoryRouter initialEntries={['/reset-password']}>
        <ResetPasswordPage />
      </MemoryRouter>,
    )

    expect(window.location.hash).toBe('')
    expect(window.location.pathname).toBe('/reset-password')

    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'StrongP@ss99' } })
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'StrongP@ss99' } })
    fireEvent.click(screen.getByRole('button', { name: 'Update password' }))

    await waitFor(() => {
      expect(mockedAuthAPI.resetPassword).toHaveBeenCalledWith({
        token: 'frag-token-123',
        password: 'StrongP@ss99',
      })
    })
    expect(mockedToast.success).toHaveBeenCalledWith('Password updated. Sign in again.')
  })

  it('ignores ?token= query strings and treats link as invalid', () => {
    window.history.replaceState(null, '', '/reset-password?token=query-token-should-fail')

    render(
      <MemoryRouter initialEntries={['/reset-password?token=query-token-should-fail']}>
        <ResetPasswordPage />
      </MemoryRouter>,
    )

    expect(
      screen.getByText('This reset link is invalid or has expired. Ask an administrator for a new link.')
    ).toBeTruthy()
    expect(screen.queryByLabelText('New password')).toBeNull()
  })
})
