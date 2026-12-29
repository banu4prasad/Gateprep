import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AxiosResponse } from 'axios'
import { AxiosHeaders } from 'axios'
import useAdminUsers from './useAdminUsers'
import { adminAPI } from '../api/api'
import toast from 'react-hot-toast'
import type { AdminUsersResponse, PasswordResetResponse } from '../types/api'

const mockMutate = vi.fn(async () => undefined)
const mockUsersResponse: AdminUsersResponse = {
  items: [
    {
      id: 7,
      email: 'student@example.com',
      full_name: 'Student One',
      role: 'aspirant',
      is_active: true,
      google_id: false,
      created_at: '2026-01-01T00:00:00Z',
    },
  ],
  total: 1,
  pending_count: 0,
  aspirants_count: 1,
  limit: 50,
  has_more: false,
  next_cursor: null,
}

vi.mock('swr', () => ({
  default: () => ({
    data: mockUsersResponse,
    isLoading: false,
    error: undefined,
    mutate: mockMutate,
  }),
}))
vi.mock('../api/api', () => ({
  fetcher: vi.fn(),
  adminAPI: {
    updateRole: vi.fn(),
    setStatus: vi.fn(),
    createPasswordReset: vi.fn(),
  },
}))
vi.mock('react-hot-toast', () => ({
  default: { success: vi.fn(), error: vi.fn() },
}))

const mockedAdminAPI = vi.mocked(adminAPI)
const mockedToast = vi.mocked(toast)

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn(async () => {}) },
    configurable: true,
  })
})

describe('useAdminUsers password reset re-auth flow', () => {
  it('opens re-auth target and sends admin_password on confirm', async () => {
    const resetData: PasswordResetResponse = {
      user_id: 7,
      full_name: 'Student One',
      reset_url: 'https://frontend.test/reset-password#token=abc',
      expires_at: '2026-12-29T18:30:00Z',
      email: 'student@example.com',
      is_local_url: false,
    }
    const response: AxiosResponse<PasswordResetResponse> = {
      data: resetData,
      status: 200,
      statusText: 'OK',
      headers: {},
      config: { headers: new AxiosHeaders() },
    }
    mockedAdminAPI.createPasswordReset.mockResolvedValueOnce(response)

    const { result } = renderHook(() => useAdminUsers())

    act(() => {
      result.current.createResetLink(7)
    })
    expect(result.current.resetTarget?.id).toBe(7)

    await act(async () => {
      await result.current.confirmCreateResetLink('AdminReauth#1')
    })

    expect(mockedAdminAPI.createPasswordReset).toHaveBeenCalledWith(7, 'AdminReauth#1')
    expect(result.current.resetTarget).toBeNull()
    expect(result.current.resetLink).toEqual(resetData)
  })

  it('surfaces 403 error on wrong admin password and keeps dialog target open', async () => {
    mockedAdminAPI.createPasswordReset.mockRejectedValueOnce({
      response: { status: 403, data: { detail: 'Invalid admin password' } },
    })

    const { result } = renderHook(() => useAdminUsers())

    act(() => {
      result.current.createResetLink(7)
    })

    await act(async () => {
      await result.current.confirmCreateResetLink('wrong-password')
    })

    expect(mockedToast.error).toHaveBeenCalledWith('Invalid admin password')
    expect(result.current.resetTarget?.id).toBe(7)
    expect(result.current.resetLink).toBeNull()
  })
})
