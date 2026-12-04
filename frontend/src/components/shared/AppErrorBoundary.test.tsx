import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom/vitest'
import AppErrorBoundary from './AppErrorBoundary'

const { captureRenderError } = vi.hoisted(() => ({ captureRenderError: vi.fn() }))
vi.mock('@/lib/sentry', () => ({ captureRenderError }))

function Broken(): never {
  throw new Error('render crash')
}

describe('AppErrorBoundary', () => {
  beforeEach(() => {
    // React logs caught render errors; keep the test output clean.
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    captureRenderError.mockClear()
  })

  it('renders its children when nothing fails', () => {
    render(
      <AppErrorBoundary>
        <p>all good</p>
      </AppErrorBoundary>,
    )

    expect(screen.getByText('all good')).toBeInTheDocument()
    expect(captureRenderError).not.toHaveBeenCalled()
  })

  it('shows the fallback with a reload button and reports the crash', () => {
    render(
      <AppErrorBoundary>
        <Broken />
      </AppErrorBoundary>,
    )

    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong')
    expect(screen.getByRole('button', { name: /reload page/i })).toBeInTheDocument()
    expect(captureRenderError).toHaveBeenCalledTimes(1)
    const [error, componentStack] = captureRenderError.mock.calls[0] ?? []
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe('render crash')
    expect(typeof componentStack).toBe('string')
  })
})
