import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import useSWR from 'swr'
import Dashboard from './Dashboard'
import TestsPage from './Tests'
import MyResults from './MyResults'
import LeaderboardPage from './Leaderboard'
import BookmarksPage from './Bookmarks'
import AdminTests from './AdminTests'
import AdminUsers from './AdminUsers'
import { ThemeProvider } from '../context/ThemeContext'
import { useAuth } from '../context/AuthContext'

vi.mock('swr', () => ({ default: vi.fn(), mutate: vi.fn() }))
vi.mock('../context/AuthContext', () => ({ useAuth: vi.fn() }))
vi.mock('../components/shared/Layout', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

const mockedUseSWR = vi.mocked(useSWR)
const mockedUseAuth = vi.mocked(useAuth)

beforeEach(() => {
  mockedUseAuth.mockReturnValue({
    user: { id: 1, email: 'user@example.com', role: 'aspirant', full_name: 'Test User' },
    loading: false,
    saveUser: vi.fn((u) => u),
    logout: vi.fn(async () => {}),
    sessionExpired: false,
  })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function swrState({
  data,
  error,
  isLoading = false,
  mutate = vi.fn(),
}: {
  data?: unknown
  error?: unknown
  isLoading?: boolean
  mutate?: () => Promise<unknown>
}): ReturnType<typeof useSWR> {
  return {
    data,
    error,
    isLoading,
    isValidating: false,
    mutate,
  }
}

function wrap(ui: React.ReactElement, initialEntry = '/') {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[initialEntry]}>{ui}</MemoryRouter>
    </ThemeProvider>,
  )
}

describe('API error vs empty states across data pages', () => {
  it('Dashboard shows error with Retry instead of empty state and retries failed keys', () => {
    const mutateTests = vi.fn()
    const mutateHistory = vi.fn()
    const mutateInProgress = vi.fn()
    mockedUseSWR.mockImplementation((key) => {
      if (key === '/tests') return swrState({ error: new Error('500'), mutate: mutateTests })
      if (key === '/tests/my/in-progress') return swrState({ error: new Error('500'), mutate: mutateInProgress })
      return swrState({ error: new Error('500'), mutate: mutateHistory })
    })

    wrap(<Dashboard />)

    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByText("Couldn't load tests")).toBeInTheDocument()
    expect(screen.queryByText(/No tests available yet/i)).not.toBeInTheDocument()
    expect(screen.getAllByText('—')).toHaveLength(4)

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(mutateTests).toHaveBeenCalledOnce()
    expect(mutateHistory).toHaveBeenCalledOnce()
    expect(mutateInProgress).toHaveBeenCalledOnce()
  })

  it('Tests shows error with Retry instead of 0-test categories', () => {
    const mutateTests = vi.fn()
    mockedUseSWR.mockImplementation((key) => {
      if (key === '/tests') return swrState({ error: new Error('down'), mutate: mutateTests })
      return swrState({ data: [] })
    })

    wrap(<TestsPage />, '/tests')

    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('0 tests')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(mutateTests).toHaveBeenCalledOnce()
  })

  it('MyResults distinguishes API error from genuine empty results', () => {
    const mutateHistory = vi.fn()
    mockedUseSWR.mockImplementation((key) => {
      if (key === '/tests/my/history') return swrState({ error: new Error('500'), mutate: mutateHistory })
      return swrState({ data: [] })
    })

    const { unmount } = wrap(<MyResults />)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('No completed tests yet')).not.toBeInTheDocument()
    expect(screen.queryByText(/0 completed tests/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(mutateHistory).toHaveBeenCalledOnce()
    unmount()

    mockedUseSWR.mockImplementation(() => swrState({ data: [] }))
    wrap(<MyResults />)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText('No completed tests yet')).toBeInTheDocument()
  })

  it('Leaderboard separates 404 not-found from server errors with Retry', () => {
    const mutate = vi.fn()
    mockedUseSWR.mockReturnValue(swrState({ error: { response: { status: 500 } }, mutate }))

    const { unmount } = wrap(
      <Routes>
        <Route path="/leaderboard/:testId" element={<LeaderboardPage />} />
      </Routes>,
      '/leaderboard/42',
    )
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('Leaderboard not found.')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(mutate).toHaveBeenCalledOnce()
    unmount()

    mockedUseSWR.mockReturnValue(swrState({ error: { response: { status: 404 } } }))
    wrap(
      <Routes>
        <Route path="/leaderboard/:testId" element={<LeaderboardPage />} />
      </Routes>,
      '/leaderboard/42',
    )
    expect(screen.getByText('Leaderboard not found.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('Bookmarks does not flash 0 saved questions while loading and shows Retry on error', () => {
    mockedUseSWR.mockReturnValue(swrState({ isLoading: true }))
    const { unmount } = wrap(<BookmarksPage />)
    expect(screen.queryByText(/0 saved questions/)).not.toBeInTheDocument()
    expect(screen.getByLabelText('Loading bookmark count')).toBeInTheDocument()
    unmount()

    const mutate = vi.fn()
    mockedUseSWR.mockReturnValue(swrState({ error: new Error('network'), mutate }))
    wrap(<BookmarksPage />)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('No bookmarks yet')).not.toBeInTheDocument()
    expect(screen.queryByText(/0 saved questions/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(mutate).toHaveBeenCalledOnce()
  })

  it('AdminTests shows error with Retry instead of 0 total and empty CTA', () => {
    const mutate = vi.fn()
    mockedUseSWR.mockReturnValue(swrState({ error: new Error('500'), mutate }))

    wrap(<AdminTests />)

    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('0 total')).not.toBeInTheDocument()
    expect(screen.queryByText(/No tests yet/i)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(mutate).toHaveBeenCalledOnce()
  })

  it('AdminUsers shows error with Retry instead of No users found', () => {
    const mutate = vi.fn()
    mockedUseSWR.mockReturnValue(swrState({ error: new Error('500'), mutate }))

    const { unmount } = wrap(<AdminUsers />)
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('No users found')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(mutate).toHaveBeenCalledOnce()
    unmount()

    mockedUseSWR.mockReturnValue(
      swrState({
        data: {
          items: [],
          total: 0,
          aspirants_count: 0,
          pending_count: 0,
          limit: 50,
          next_cursor: null,
          has_more: false,
        },
      }),
    )
    wrap(<AdminUsers />)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getAllByText('No users found').length).toBeGreaterThan(0)
  })
})
