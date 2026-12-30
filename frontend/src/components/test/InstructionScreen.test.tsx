import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import InstructionScreen from './InstructionScreen'
import { ThemeProvider } from '../../context/ThemeContext'
import type { TestDetail } from '../../types/api'

afterEach(() => {
  cleanup()
})

describe('InstructionScreen', () => {
  it('documents scoring, leaderboard, reattempt limit, autosave, practice storage, violations, and calculator', () => {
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
})
