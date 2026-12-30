import { act, cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TimerDisplay from './TimerDisplay'

vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('TimerDisplay accessibility', () => {
  it('exposes role=timer, non-color low-time cue, and assertive live announcement', () => {
    vi.useFakeTimers()
    const now = performance.now()
    render(<TimerDisplay endTime={now + 5 * 60 * 1000 + 500} onExpire={vi.fn()} />)

    const timer = screen.getByRole('timer')
    expect(timer).toHaveAttribute('aria-live', 'off')

    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(screen.getByText('Low time')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('5 minutes remaining')
  })
})
