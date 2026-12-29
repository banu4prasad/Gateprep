import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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

beforeEach(() => {
  mockedUseAuth.mockReturnValue({
    user: { id: 1, email: 'asp@example.com', role: 'aspirant', full_name: 'Test Aspirant' },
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

function swrResult(data: BookmarkItem[]): ReturnType<typeof useSWR> {
  return {
    data,
    error: undefined,
    mutate: vi.fn(),
    isValidating: false,
    isLoading: false,
  }
}

describe('BookmarksPage content_redacted handling', () => {
  it('renders redacted placeholder, hides content when expanded, and keeps note visible', () => {
    const redacted: BookmarkItem = {
      id: 1,
      question_id: 10,
      question_text: '',
      question_type: 'mcq',
      question_image_url: null,
      options: [],
      option_images: null,
      correct_answer: null,
      marks: 2,
      subject: 'Math',
      topic: null,
      note: 'Revisit after exam',
      created_at: '2026-01-01T00:00:00Z',
      test_id: 5,
      test_title: 'GATE Mock 1',
      content_redacted: true,
    }
    mockedUseSWR.mockReturnValue(swrResult([redacted]))

    render(
      <ThemeProvider>
        <MemoryRouter>
          <BookmarksPage />
        </MemoryRouter>
      </ThemeProvider>,
    )

    expect(screen.getByText('Question hidden until you submit this test')).toBeInTheDocument()
    expect(screen.getByText(/GATE Mock 1/)).toBeInTheDocument()
    expect(screen.getByText('Revisit after exam')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Toggle details' }))

    expect(
      screen.getByText('Question text, options, and images will appear here after you submit this test.'),
    ).toBeInTheDocument()
    expect(screen.queryByAltText('Question illustration')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Revisit after exam' })).toBeInTheDocument()
  })

  it('renders question text and options when content_redacted is false', () => {
    const visible: BookmarkItem = {
      id: 2,
      question_id: 11,
      question_text: 'What is 2 + 2?',
      question_type: 'mcq',
      question_image_url: null,
      options: ['2', '3', '4', '5'],
      option_images: null,
      correct_answer: 'C',
      marks: 1,
      subject: 'Math',
      topic: null,
      note: null,
      created_at: '2026-01-01T00:00:00Z',
      test_id: 5,
      test_title: 'GATE Mock 1',
      content_redacted: false,
    }
    mockedUseSWR.mockReturnValue(swrResult([visible]))

    render(
      <ThemeProvider>
        <MemoryRouter>
          <BookmarksPage />
        </MemoryRouter>
      </ThemeProvider>,
    )

    expect(screen.getByText('What is 2 + 2?')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Toggle details' }))
    expect(screen.getByText('4')).toBeInTheDocument()
  })
})
