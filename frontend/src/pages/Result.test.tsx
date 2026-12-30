import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { ThemeProvider } from '../context/ThemeContext'
import { useAuth } from '../context/AuthContext'
import { useResultData } from '../hooks/useResultData'
import type { PersistedResult, PersistedResultAnswer } from '../types/api'
import ResultPage, { AnswerStatusIcon } from './Result'

vi.mock('../context/AuthContext', () => ({ useAuth: vi.fn() }))
vi.mock('../hooks/useResultData', () => ({ useResultData: vi.fn() }))

const mockedUseAuth = vi.mocked(useAuth)
const mockedUseResultData = vi.mocked(useResultData)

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

function makeAnswer(is_correct: boolean | null): PersistedResultAnswer {
  return {
    question_id: 1,
    question_type: 'mcq',
    question_text: 'Sample question',
    question_image_url: null,
    options: ['A', 'B'],
    option_images: null,
    correct_answer: 'A',
    selected_answer: is_correct === null ? null : is_correct ? 'A' : 'B',
    is_correct,
    marks: 1,
    marks_awarded: is_correct ? 1 : 0,
    negative_marks: 0,
    time_spent_seconds: 10,
    topper_answer: null,
    topper_time_seconds: 5,
  }
}

describe('AnswerStatusIcon accessibility', () => {
  it('exposes screen-reader status labels for correct, incorrect, and skipped answers', () => {
    const { rerender } = render(<AnswerStatusIcon qa={makeAnswer(true)} />)
    expect(screen.getByText('Correct')).toBeInTheDocument()

    rerender(<AnswerStatusIcon qa={makeAnswer(false)} />)
    expect(screen.getByText('Incorrect')).toBeInTheDocument()

    rerender(<AnswerStatusIcon qa={makeAnswer(null)} />)
    expect(screen.getByText('Skipped')).toBeInTheDocument()
  })
})

describe('ResultPage accessibility and navigation', () => {
  it('renders h1 test title, back link to /results, and non-nested bookmark button', () => {
    const result: PersistedResult = {
      attempt_id: 50,
      client_result_id: null,
      attempt_number: 1,
      attempts_remaining: 5,
      max_attempts: 6,
      counts_for_leaderboard: true,
      persisted: true,
      test_id: 1,
      test_title: 'Operating Systems Mock',
      score: 2,
      total_marks: 4,
      percentage: 50,
      correct: 1,
      incorrect: 1,
      skipped: 0,
      submitted_at: '2026-02-01T12:00:00Z',
      tab_violations: 0,
      rank: 1,
      total_participants: 1,
      topper: null,
      answers: [
        {
          question_id: 10,
          question_type: 'mcq',
          question_text: 'What is a semaphore?',
          question_image_url: null,
          options: ['A', 'B'],
          option_images: null,
          correct_answer: 'A',
          selected_answer: 'A',
          is_correct: true,
          marks: 2,
          marks_awarded: 2,
          negative_marks: 0,
          time_spent_seconds: 15,
          topper_answer: null,
          topper_time_seconds: 0,
        },
      ],
    }

    mockedUseResultData.mockReturnValue({
      attemptId: '50',
      isPractice: false,
      result,
      bookmarked: new Set(),
      attempts: [],
      loading: false,
      toggleBookmark: vi.fn(async () => {}),
    })

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/results/50']}>
          <ResultPage />
        </MemoryRouter>
      </ThemeProvider>,
    )

    expect(screen.getByRole('heading', { level: 1, name: /Operating Systems Mock/i })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Back to Results/i })).toHaveAttribute('href', '/results')

    const bookmarkBtn = screen.getByRole('button', { name: 'Add bookmark' })
    expect(bookmarkBtn.parentElement?.querySelector('button[aria-expanded]')).not.toBeNull()
    expect(bookmarkBtn.closest('button[aria-expanded]')).toBeNull()
  })
})
