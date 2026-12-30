import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import useSWR from 'swr'
import TestsPage from './Tests'
import Dashboard from './Dashboard'
import LeaderboardPage from './Leaderboard'
import BookmarksPage from './Bookmarks'
import InstructionScreen from '../components/test/InstructionScreen'
import { getRouteTitle } from '../hooks/useDocumentTitle'
import { formatDateIN } from '../utils/dateFormat'
import { ThemeProvider } from '../context/ThemeContext'
import { useAuth } from '../context/AuthContext'
import type {
  BookmarkItem,
  HistoryItem,
  InProgressAttempt,
  LeaderboardResponse,
  TestCatalogItem,
  TestDetail,
} from '../types/api'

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

describe('Phase 3B discovery, dashboard, instructions, and list polish', () => {
  it('supports direct search and calm action labels across categories on TestsPage', () => {
    mockedUseSWR.mockImplementation(key => {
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

  it('shows Continue where you left off, Recent Activity, and unstarted recommendations on Dashboard', () => {
    mockedUseSWR.mockImplementation(key => {
      if (key === '/tests') return swrValue(catalog)
      if (key === '/tests/my/history') return swrValue(submittedHistory)
      if (key === '/tests/my/in-progress') return swrValue(activeAttempts)
      return swrValue([])
    })

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/dashboard']}>
          <Dashboard />
        </MemoryRouter>
      </ThemeProvider>,
    )

    expect(screen.getByRole('heading', { name: 'Continue where you left off' })).toBeInTheDocument()
    expect(screen.getByText('12 / 40 questions answered')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Resume Attempt' })).toHaveAttribute('href', '/tests/2')
    expect(screen.getByRole('heading', { name: 'Recent Activity & Score Trend' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Recommended Next Tests' })).toBeInTheDocument()
    expect(screen.getAllByText('80%')).toHaveLength(2)
    expect(screen.getByRole('link', { name: 'View Instructions' })).toHaveAttribute('href', '/tests/3')
  })

  it('shows browser-only label for in-progress practice reattempts on Dashboard and Tests', () => {
    const practiceAttempt: InProgressAttempt[] = [{ ...activeAttempts[0], is_practice: true, answered_count: 0 }]
    mockedUseSWR.mockImplementation(key => {
      if (key === '/tests') return swrValue(catalog)
      if (key === '/tests/my/history') return swrValue(submittedHistory)
      if (key === '/tests/my/in-progress') return swrValue(practiceAttempt)
      return swrValue([])
    })

    const dash = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/dashboard']}>
          <Dashboard />
        </MemoryRouter>
      </ThemeProvider>,
    )
    expect(screen.getByText('Practice attempt · browser-only')).toBeInTheDocument()
    expect(screen.queryByText('0 / 40 questions answered')).not.toBeInTheDocument()
    dash.unmount()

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

  it('documents scoring, leaderboard, reattempt limit, autosave, practice storage, violations, and calculator in InstructionScreen', () => {
    const detail: TestDetail = {
      id: 3,
      title: 'Networks Full Test',
      description: null,
      duration_minutes: 180,
      total_marks: 100,
      question_count: 65,
      series_id: null,
      created_at: '2026-02-03T00:00:00Z',
      test_type: 'full_length',
      max_attempts: 6,
    }

    render(
      <ThemeProvider>
        <InstructionScreen
          accepted={false}
          beginTest={vi.fn(async () => {})}
          navigate={vi.fn()}
          setAccepted={vi.fn()}
          starting={false}
          test={detail}
        />
      </ThemeProvider>,
    )

    expect(screen.getByText(/MCQ \(single correct\)/i)).toBeInTheDocument()
    expect(screen.getByText(/MSQ \(multiple select\)/i)).toBeInTheDocument()
    expect(screen.getByText(/NAT \(numerical answer\)/i)).toBeInTheDocument()
    expect(screen.getByText(/first attempt/i)).toBeInTheDocument()
    expect(screen.getByText(/6 times/i)).toBeInTheDocument()
    expect(screen.getByText(/stored in this browser only/i)).toBeInTheDocument()
    expect(screen.getByText(/virtual calculator/i)).toBeInTheDocument()
    expect(screen.getByText(/not tamper-proof proctoring/i)).toBeInTheDocument()
  })

  it('hides Leaderboard pagination when total_participants fits on one page and shows it when > 50', () => {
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

  it('renders test filter on BookmarksPage and formats dates consistently', () => {
    const bookmarks: BookmarkItem[] = [
      {
        id: 1,
        question_id: 10,
        test_id: 1,
        test_title: 'DBMS Quiz 1',
        question_text: 'What is BCNF?',
        question_type: 'mcq',
        options: ['A', 'B'],
        marks: 2,
        subject: 'Databases',
        topic: null,
        note: null,
        created_at: '2026-02-10T00:00:00Z',
      },
      {
        id: 2,
        question_id: 11,
        test_id: 2,
        test_title: 'COA Mock 1',
        question_text: 'Pipeline hazard',
        question_type: 'mcq',
        options: ['A', 'B'],
        marks: 2,
        subject: 'Computer Organization & Architecture',
        topic: null,
        note: null,
        created_at: '2026-02-11T00:00:00Z',
      },
    ]
    mockedUseSWR.mockImplementation(() => swrValue(bookmarks))

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/bookmarks']}>
          <BookmarksPage />
        </MemoryRouter>
      </ThemeProvider>,
    )

    expect(screen.getByText('All tests')).toBeInTheDocument()
    expect(formatDateIN('2025-02-14T00:00:00Z')).toBe('14 Feb 2025')
    expect(getRouteTitle('/settings')).toBe('Account Settings')
    expect(getRouteTitle('/tests/42/leaderboard')).toBe('Leaderboard')
  })
})
