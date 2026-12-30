import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import ForgotPasswordPage from './ForgotPassword'
import { ThemeProvider } from '../context/ThemeContext'

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

describe('ForgotPasswordPage', () => {
  it('displays support email when VITE_SUPPORT_EMAIL is set and fallback when unset', () => {
    vi.stubEnv('VITE_SUPPORT_EMAIL', '')
    const first = render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/forgot-password']}>
          <ForgotPasswordPage />
        </MemoryRouter>
      </ThemeProvider>,
    )
    expect(screen.getByText(/Reach out to your cohort administrator/i)).toBeInTheDocument()
    first.unmount()

    vi.stubEnv('VITE_SUPPORT_EMAIL', 'support@gateprep.test')
    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/forgot-password']}>
          <ForgotPasswordPage />
        </MemoryRouter>
      </ThemeProvider>,
    )
    expect(screen.getByRole('link', { name: 'support@gateprep.test' })).toHaveAttribute(
      'href',
      expect.stringContaining('mailto:support@gateprep.test'),
    )
  })
})
