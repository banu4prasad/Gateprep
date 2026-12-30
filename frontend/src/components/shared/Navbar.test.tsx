import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import Navbar from './Navbar'
import { ThemeProvider } from '../../context/ThemeContext'
import { useAuth } from '../../context/AuthContext'

vi.mock('../../context/AuthContext', () => ({ useAuth: vi.fn() }))

const mockedUseAuth = vi.mocked(useAuth)

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

function wrap(route: string) {
  return render(
    <ThemeProvider>
      <MemoryRouter initialEntries={[route]}>
        <Navbar />
      </MemoryRouter>
    </ThemeProvider>,
  )
}

describe('Navbar role scoping and navigation', () => {
  it('keeps Navbar scoped to /pending for unapproved users without aspirant links', () => {
    mockedUseAuth.mockReturnValue({
      user: { id: 3, email: 'pending@example.com', role: 'user', full_name: 'Pending Student' },
      loading: false,
      saveUser: vi.fn((u) => ({ id: u.id, email: u.email, role: u.role, full_name: u.full_name })),
      logout: vi.fn(async () => {}),
      sessionExpired: false,
    })

    wrap('/settings')
    expect(screen.getByRole('link', { name: 'GATEPrep' })).toHaveAttribute('href', '/pending')
    expect(screen.getByRole('link', { name: 'Approval Status' })).toHaveAttribute('href', '/pending')
    expect(screen.queryByRole('link', { name: 'Tests' })).not.toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: 'Mobile Navigation' })).not.toBeInTheDocument()
  })

  it('shows Student View for admins on /admin and Back to Admin on aspirant pages plus Settings link', () => {
    mockedUseAuth.mockReturnValue({
      user: { id: 2, email: 'admin@example.com', role: 'admin', full_name: 'Admin User' },
      loading: false,
      saveUser: vi.fn((u) => ({ id: u.id, email: u.email, role: u.role, full_name: u.full_name })),
      logout: vi.fn(async () => {}),
      sessionExpired: false,
    })

    const adminView = wrap('/admin')
    for (const link of screen.getAllByRole('link', { name: 'Student View' })) {
      expect(link).toHaveAttribute('href', '/dashboard')
    }
    expect(screen.getByRole('link', { name: 'Account settings' })).toHaveAttribute('href', '/settings')
    adminView.unmount()

    wrap('/dashboard')
    for (const link of screen.getAllByRole('link', { name: 'Back to Admin' })) {
      expect(link).toHaveAttribute('href', '/admin')
    }
  })
})
