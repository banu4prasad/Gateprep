import { useLayoutEffect } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import App from './App'
import { SESSION_HINT_KEY } from './context/AuthContext'
import * as katexLoader from './components/shared/katexLoader'
import { GuestRoute, ProtectedRoute } from './components/shared/ProtectedRoute'
import { useAuth } from './context/AuthContext'

const mockApiGet = vi.fn()
const mockApiPost = vi.fn()

vi.mock('./api/client', () => ({
  default: {
    get: (...args: unknown[]) => mockApiGet(...args),
    post: (...args: unknown[]) => mockApiPost(...args),
  },
  AUTH_UNAUTHORIZED_EVENT: 'gateprep:auth-unauthorized',
  startTokenRefresh: vi.fn(),
  stopTokenRefresh: vi.fn(),
}))

function LocationRecorder({ historyLog }: { historyLog: string[] }) {
  const location = useLocation()
  // Record synchronously in layout phase so waitFor MutationObserver callbacks never observe a DOM commit before the location entry is logged.
  useLayoutEffect(() => {
    const full = `${location.pathname}${location.search}`
    if (historyLog[historyLog.length - 1] !== full) {
      historyLog.push(full)
    }
  }, [location.pathname, location.search, historyLog])
  return null
}

function makeDeferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('App routing, auth guard loading, and 404 handling', () => {
  it('renders 404 Not Found with Back to Dashboard for signed-in aspirant without any /login hop', async () => {
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/auth/me') {
        return Promise.resolve({
          data: { id: 1, email: 'a@example.com', role: 'aspirant', full_name: 'Ada Lovelace' },
        })
      }
      return Promise.resolve({ data: [] })
    })
    mockApiPost.mockResolvedValue({ data: {} })

    const historyLog: string[] = []
    render(
      <MemoryRouter initialEntries={['/does-not-exist']}>
        <LocationRecorder historyLog={historyLog} />
        <App />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument())
    expect(historyLog).toEqual(['/does-not-exist'])
    expect(historyLog).not.toContain('/login')
    expect(historyLog).not.toContain('/dashboard')

    const backLink = screen.getByRole('link', { name: 'Back to Dashboard' })
    expect(backLink).toHaveAttribute('href', '/dashboard')
    expect(screen.getByRole('navigation', { name: 'Main Navigation' })).toBeInTheDocument()
  })

  it('points Back to Dashboard to /admin for signed-in admins on 404', async () => {
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/auth/me') {
        return Promise.resolve({
          data: { id: 2, email: 'admin@example.com', role: 'admin', full_name: 'Admin User' },
        })
      }
      return Promise.resolve({ data: [] })
    })
    mockApiPost.mockResolvedValue({ data: {} })

    render(
      <MemoryRouter initialEntries={['/missing-admin-page']}>
        <App />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument())
    expect(screen.getByRole('link', { name: 'Back to Dashboard' })).toHaveAttribute('href', '/admin')
  })

  it('renders standalone 404 card without aspirant navbar for pending users', async () => {
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/auth/me') {
        return Promise.resolve({
          data: { id: 3, email: 'pending@example.com', role: 'user', full_name: 'Pending User' },
        })
      }
      return Promise.resolve({ data: [] })
    })

    render(
      <MemoryRouter initialEntries={['/does-not-exist']}>
        <App />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument())
    expect(screen.queryByRole('navigation', { name: 'Main Navigation' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to Approval Status' })).toHaveAttribute('href', '/pending')
  })

  it('renders public 404 with Back to Sign in and no redirect when signed out', async () => {
    mockApiGet.mockRejectedValue(new Error('Unauthorized'))

    const historyLog: string[] = []
    render(
      <MemoryRouter initialEntries={['/does-not-exist']}>
        <LocationRecorder historyLog={historyLog} />
        <App />
      </MemoryRouter>,
    )

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument())
    expect(historyLog).toEqual(['/does-not-exist'])
    expect(screen.getByRole('link', { name: 'Back to Sign in' })).toHaveAttribute('href', '/login')
  })

  it('redirects / directly to /dashboard for aspirant with at most one hop and no /login hop', async () => {
    localStorage.setItem(SESSION_HINT_KEY, '1')
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/auth/me') {
        return Promise.resolve({
          data: { id: 1, email: 'a@example.com', role: 'aspirant', full_name: 'Ada Lovelace' },
        })
      }
      return Promise.resolve({ data: [] })
    })
    mockApiPost.mockResolvedValue({ data: {} })

    const historyLog: string[] = []
    render(
      <MemoryRouter initialEntries={['/']}>
        <LocationRecorder historyLog={historyLog} />
        <App />
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /^Hello,/ })).toBeInTheDocument()
      expect(historyLog[historyLog.length - 1]).toBe('/dashboard')
    })
    expect(historyLog).toEqual(['/', '/dashboard'])
    expect(historyLog).not.toContain('/login')
  })

  it('redirects / directly to /login without calling /auth/me when no session hint exists', async () => {
    const historyLog: string[] = []
    render(
      <MemoryRouter initialEntries={['/']}>
        <LocationRecorder historyLog={historyLog} />
        <App />
      </MemoryRouter>,
    )

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
      expect(historyLog[historyLog.length - 1]).toBe('/login')
    })
    expect(mockApiGet).not.toHaveBeenCalled()
    expect(historyLog).toEqual(['/', '/login'])
  })

  it('redirects / directly to /login once after waiting for /auth/me when a stale session hint exists', async () => {
    localStorage.setItem(SESSION_HINT_KEY, '1')
    const deferred = makeDeferred<{ data: unknown }>()
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/auth/me') return deferred.promise
      return Promise.resolve({ data: [] })
    })

    const historyLog: string[] = []
    render(
      <MemoryRouter initialEntries={['/']}>
        <LocationRecorder historyLog={historyLog} />
        <App />
      </MemoryRouter>,
    )

    expect(screen.getByText('Loading...')).toBeInTheDocument()
    expect(historyLog).toEqual(['/'])

    deferred.reject(new Error('Unauthorized'))
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument()
      expect(historyLog[historyLog.length - 1]).toBe('/login')
    })
    expect(historyLog).toEqual(['/', '/login'])
    expect(localStorage.getItem(SESSION_HINT_KEY)).toBeNull()
  })

  it('waits for session loading in ProtectedRoute and GuestRoute before redirecting', async () => {
    const deferred = makeDeferred<{ data: { id: number; email: string; role: string; full_name: string } }>()
    mockApiGet.mockImplementation((url: string) => {
      if (url === '/auth/me') return deferred.promise
      return Promise.resolve({ data: [] })
    })

    function Probe() {
      const location = useLocation()
      const { user, loading } = useAuth()
      return <output data-testid="probe">{`${location.pathname}:${String(loading)}:${user?.role ?? 'none'}`}</output>
    }

    const { AuthProvider } = await import('./context/AuthContext')

    render(
      <MemoryRouter initialEntries={['/protected']}>
        <AuthProvider>
          <Routes>
            <Route
              path="/protected"
              element={
                <ProtectedRoute role="aspirant">
                  <div>Secret</div>
                </ProtectedRoute>
              }
            />
            <Route
              path="/guest"
              element={
                <GuestRoute>
                  <div>Guest</div>
                </GuestRoute>
              }
            />
            <Route path="/login" element={<Probe />} />
          </Routes>
        </AuthProvider>
      </MemoryRouter>,
    )

    // Still loading: must show PageLoader and not redirect prematurely
    expect(screen.getByText('Loading...')).toBeInTheDocument()
    expect(screen.queryByTestId('probe')).not.toBeInTheDocument()

    deferred.reject(new Error('Unauthorized'))
    await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent('/login:false:none'))
  })

  it('skips KaTeX idle preload for unauthenticated and pending visitors', async () => {
    const preloadSpy = vi.spyOn(katexLoader, 'preloadKatex')
    const ricMock = vi.fn(() => 1)
    const cancelRicMock = vi.fn()
    Object.defineProperty(window, 'requestIdleCallback', { value: ricMock, configurable: true, writable: true })
    Object.defineProperty(window, 'cancelIdleCallback', { value: cancelRicMock, configurable: true, writable: true })

    try {
      mockApiGet.mockRejectedValue(new Error('Unauthorized'))
      const guestView = render(
        <MemoryRouter initialEntries={['/login']}>
          <App />
        </MemoryRouter>,
      )
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument())
      expect(ricMock).not.toHaveBeenCalled()
      expect(preloadSpy).not.toHaveBeenCalled()
      guestView.unmount()

      mockApiGet.mockImplementation((url: string) => {
        if (url === '/auth/me') {
          return Promise.resolve({
            data: { id: 3, email: 'pending@example.com', role: 'user', full_name: 'Pending User' },
          })
        }
        return Promise.resolve({ data: [] })
      })
      render(
        <MemoryRouter initialEntries={['/pending']}>
          <App />
        </MemoryRouter>,
      )
      await waitFor(() => expect(screen.getByRole('heading', { name: 'Awaiting Approval' })).toBeInTheDocument())
      expect(ricMock).not.toHaveBeenCalled()
      expect(preloadSpy).not.toHaveBeenCalled()
    } finally {
      Reflect.deleteProperty(window, 'requestIdleCallback')
      Reflect.deleteProperty(window, 'cancelIdleCallback')
    }
  })

  it('preloads KaTeX via requestIdleCallback with 2000ms timeout after aspirant auth and cancels on unmount', async () => {
    const preloadSpy = vi.spyOn(katexLoader, 'preloadKatex')
    const scheduledCallbacks: Array<() => void> = []
    const ricMock = vi.fn((cb: () => void) => {
      scheduledCallbacks.push(cb)
      return 42
    })
    const cancelRicMock = vi.fn()
    Object.defineProperty(window, 'requestIdleCallback', { value: ricMock, configurable: true, writable: true })
    Object.defineProperty(window, 'cancelIdleCallback', { value: cancelRicMock, configurable: true, writable: true })

    try {
      mockApiGet.mockImplementation((url: string) => {
        if (url === '/auth/me') {
          return Promise.resolve({
            data: { id: 1, email: 'a@example.com', role: 'aspirant', full_name: 'Ada Lovelace' },
          })
        }
        return Promise.resolve({ data: [] })
      })
      mockApiPost.mockResolvedValue({ data: {} })

      const view = render(
        <MemoryRouter initialEntries={['/dashboard']}>
          <App />
        </MemoryRouter>,
      )

      await waitFor(() => {
        expect(ricMock).toHaveBeenCalledWith(expect.any(Function), { timeout: 2000 })
      })
      expect(preloadSpy).not.toHaveBeenCalled()

      expect(scheduledCallbacks).toHaveLength(1)
      scheduledCallbacks[0]()
      expect(preloadSpy).toHaveBeenCalledTimes(1)
      await preloadSpy.mock.results[0]?.value

      view.unmount()
      expect(cancelRicMock).toHaveBeenCalledWith(42)
    } finally {
      Reflect.deleteProperty(window, 'requestIdleCallback')
      Reflect.deleteProperty(window, 'cancelIdleCallback')
    }
  })
})
