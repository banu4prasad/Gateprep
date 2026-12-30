import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import useSWR from 'swr'
import TestsPage from './Tests'
import { ThemeProvider } from '../context/ThemeContext'
import { useAuth } from '../context/AuthContext'
import type { HistoryItem, InProgressAttempt, TestCatalogItem } from '../types/api'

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

const catalog: TestCatalogItem[] = [
  {
    id: 1,
    title: 'DBMS Quiz 1',
    description: 'Normalization',
    duration_minutes: 45,
    question_count: 20,
    total_marks: 30,
    created_at: '2026-02-01T00:00:00Z',
    series_id: null,
    series_name: null,
    test_type: null,
    subject: 'Databases',
    category: 'weekly_quiz',
  },
  {
    id: 2,
    title: 'COA Mock 1',
    description: 'Pipelining',
    duration_minutes: 90,
    question_count: 40,
    total_marks: 60,
    created_at: '2026-02-02T00:00:00Z',
    series_id: null,
    series_name: 'made_easy',
    test_type: 'topic_wise',
    subject: 'Computer Organization & Architecture',
    category: 'test_series',
  },
  {
    id: 3,
    title: 'Networks Full Test',
    description: 'TCP/IP',
    duration_minutes: 180,
    question_count: 65,
    total_marks: 100,
    created_at: '2026-02-03T00:00:00Z',
    series_id: null,
    series_name: 'go_classes',
    test_type: 'full_length',
    subject: 'Computer Networks',
    category: 'test_series',
  },
]

const submittedHistory: HistoryItem[] = [
  {
    id: 101,
    test_id: 1,
    status: 'submitted',
    started_at: '2026-02-10T10:00:00Z',
    submitted_at: '2026-02-10T10:40:00Z',
    score: 24,
    total_marks: 30,
    tab_violations: 0,
    fullscreen_violations: 0,
  },
]

const activeAttempts: InProgressAttempt[] = [
  {
    attempt_id: 202,
    test_id: 2,
    test_title: 'COA Mock 1',
    started_at: '2026-02-12T10:00:00Z',
    expires_at: '2026-02-12T11:30:30Z',
    duration_minutes: 90,
    question_count: 40,
    answered_count: 12,
    is_practice: false,
  },
]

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

describe('TestsPage discovery and actions', () => {
  it('supports direct search and calm action labels across categories', () => {
    mockedUseSWR.mockImplementation((key) => {
      if (key === '/tests') return swrValue(catalog)
      if (key === '/tests/my/history') return swrValue(submittedHistory)
      if (key === '/tests/my/in-progress') return swrValue(activeAttempts)
      return swrValue([])
    })

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/tests']}>
          <TestsPage />
        </MemoryRouter>
      </ThemeProvider>,
    )

    expect(screen.getByText('All Tests (3)')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View Instructions' })).toHaveAttribute('href', '/tests/3')
    expect(screen.getByRole('link', { name: 'Resume' })).toHaveAttribute('href', '/tests/2')
    expect(screen.getByRole('link', { name: 'View Result' })).toHaveAttribute('href', '/results/101')
    expect(screen.getByRole('link', { name: 'Retake' })).toHaveAttribute('href', '/tests/1')
    expect(screen.getByText('Made Easy · Topic Wise · Computer Organization & Architecture')).toBeInTheDocument()

    fireEvent.change(screen.getByRole('textbox', { name: 'Search tests' }), { target: { value: 'Networks' } })
    expect(screen.getByText('Matching Tests (1)')).toBeInTheDocument()
    expect(screen.getByText('Networks Full Test')).toBeInTheDocument()
    expect(screen.queryByText('DBMS Quiz 1')).not.toBeInTheDocument()
  })

  it('shows browser-only label for in-progress practice reattempts', () => {
    const practiceAttempt: InProgressAttempt[] = [{ ...activeAttempts[0], is_practice: true, answered_count: 0 }]
    mockedUseSWR.mockImplementation((key) => {
      if (key === '/tests') return swrValue(catalog)
      if (key === '/tests/my/history') return swrValue(submittedHistory)
      if (key === '/tests/my/in-progress') return swrValue(practiceAttempt)
      return swrValue([])
    })

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/tests']}>
          <TestsPage />
        </MemoryRouter>
      </ThemeProvider>,
    )

    expect(screen.getByText('Practice attempt · browser-only')).toBeInTheDocument()
    expect(screen.queryByText('0 / 40 answered')).not.toBeInTheDocument()
  })
})
