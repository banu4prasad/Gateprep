import { cleanup, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import useSWR from 'swr'
import { ThemeProvider } from '../context/ThemeContext'
import { useAuth } from '../context/AuthContext'
import type { LeaderboardEntry, LeaderboardResponse } from '../types/api'
import LeaderboardPage, {
  formatLeaderboardDate,
  getPercentageTone,
  getPodiumOrder,
  LeaderboardPodium,
  LeaderboardTable,
} from './Leaderboard'

vi.mock('swr', () => ({ default: vi.fn(), mutate: vi.fn() }))
vi.mock('../context/AuthContext', () => ({ useAuth: vi.fn() }))

const mockedUseSWR = vi.mocked(useSWR)
const mockedUseAuth = vi.mocked(useAuth)

function swrValue(data: unknown): ReturnType<typeof useSWR> {
  return {
    data,
    error: undefined,
    mutate: vi.fn(),
    isValidating: false,
    isLoading: false,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockedUseAuth.mockReturnValue({
    user: { id: 1, email: 'ada@example.com', role: 'aspirant', full_name: 'Ada Lovelace' },
    loading: false,
    saveUser: vi.fn((u) => u),
    logout: vi.fn(async () => {}),
    sessionExpired: false,
  })
})

afterEach(() => {
  cleanup()
})

describe('Leaderboard helpers', () => {
  it('orders podium entries as second, first, third', () => {
    const entries = [
      { rank: 1, full_name: 'Alice' },
      { rank: 2, full_name: 'Bob' },
      { rank: 3, full_name: 'Charlie' },
    ]

    expect(getPodiumOrder(entries)).toEqual([entries[1], entries[0], entries[2]])
  })

  it('returns the correct percentage tone for score thresholds', () => {
    expect(getPercentageTone(80)).toBe('text-success-text')
    expect(getPercentageTone(60)).toBe('text-warning-text')
    expect(getPercentageTone(40)).toBe('text-destructive')
  })

  it('formats dates with the Indian locale and null-safe fallback', () => {
    expect(formatLeaderboardDate('2025-02-14T00:00:00Z')).toBe('14 Feb 2025')
    expect(formatLeaderboardDate(null)).toBe('—')
  })
})

describe('Leaderboard accessibility', () => {
  const entries: LeaderboardEntry[] = [
    {
      rank: 1,
      full_name: 'Alice',
      score: 95,
      total_marks: 100,
      percentage: 95,
      submitted_at: '2025-02-14T00:00:00Z',
      tab_violations: 0,
      is_current_user: false,
    },
    {
      rank: 2,
      full_name: 'Bob',
      score: 85,
      total_marks: 100,
      percentage: 85,
      submitted_at: '2025-02-14T00:00:00Z',
      tab_violations: 0,
      is_current_user: false,
    },
    {
      rank: 3,
      full_name: 'Charlie',
      score: 75,
      total_marks: 100,
      percentage: 75,
      submitted_at: '2025-02-14T00:00:00Z',
      tab_violations: 0,
      is_current_user: false,
    },
    {
      rank: 4,
      full_name: 'Dana',
      score: 65,
      total_marks: 100,
      percentage: 65,
      submitted_at: '2025-02-14T00:00:00Z',
      tab_violations: 0,
      is_current_user: false,
    },
  ]

  it('exposes accessible rank text for top 3 entries in LeaderboardTable', () => {
    render(<LeaderboardTable entries={entries} />)

    const rows = screen.getAllByRole('row').slice(1)
    expect(within(rows[0]).getByText('#1')).toBeInTheDocument()
    expect(within(rows[1]).getByText('#2')).toBeInTheDocument()
    expect(within(rows[2]).getByText('#3')).toBeInTheDocument()
    expect(within(rows[3]).getByText('#4')).toBeInTheDocument()
  })

  it('exposes accessible rank text on LeaderboardPodium cards', () => {
    render(<LeaderboardPodium entries={entries} />)

    expect(screen.getByText('#1')).toBeInTheDocument()
    expect(screen.getByText('#2')).toBeInTheDocument()
    expect(screen.getByText('#3')).toBeInTheDocument()
  })
})

describe('LeaderboardPage pagination', () => {
  it('hides pagination when total_participants fits on one page and shows it when > 50', () => {
    const singlePage: LeaderboardResponse = {
      test_id: 1,
      test_title: 'DBMS Quiz 1',
      total_participants: 2,
      current_user_rank: 1,
      limit: 50,
      offset: 0,
      leaderboard: [
        { rank: 1, full_name: 'Ada', score: 25, total_marks: 30, percentage: 83.3, submitted_at: '2026-02-10T00:00:00Z', tab_violations: 0, is_current_user: true },
        { rank: 2, full_name: 'Grace', score: 20, total_marks: 30, percentage: 66.7, submitted_at: '2026-02-10T00:00:00Z', tab_violations: 0, is_current_user: false },
      ],
    }

    mockedUseSWR.mockImplementation(() => swrValue(singlePage))
    const { unmount } = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/tests/1/leaderboard']}>
          <Routes>
            <Route path="/tests/:testId/leaderboard" element={<LeaderboardPage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    )
    expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument()
    unmount()

    mockedUseSWR.mockImplementation(() => swrValue({ ...singlePage, total_participants: 52 }))
    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/tests/1/leaderboard']}>
          <Routes>
            <Route path="/tests/:testId/leaderboard" element={<LeaderboardPage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>,
    )
    expect(screen.getByRole('button', { name: 'Next' })).toBeInTheDocument()
  })
})
