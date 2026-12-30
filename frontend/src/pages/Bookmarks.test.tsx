import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import useSWR from 'swr'
import BookmarksPage from './Bookmarks'
import { ThemeProvider } from '../context/ThemeContext'
import { useAuth } from '../context/AuthContext'
import type { BookmarkItem } from '../types/api'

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

describe('BookmarksPage filters', () => {
  it('renders test filter when bookmarks span multiple tests', () => {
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
  })
})
