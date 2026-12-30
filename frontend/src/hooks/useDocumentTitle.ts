import { useEffect } from 'react'

const DEFAULT_TITLE = 'GATE Prep Platform'

/** Sets `document.title` for the active route and restores the default title on unmount. */
export function useDocumentTitle(title: string | null | undefined): void {
  useEffect(() => {
    const trimmed = title?.trim()
    document.title = trimmed ? `${trimmed} · GATEPrep` : DEFAULT_TITLE
    return () => {
      document.title = DEFAULT_TITLE
    }
  }, [title])
}

/** Maps a pathname to a concise, human-readable browser tab title. */
export function getRouteTitle(pathname: string): string {
  if (pathname === '/login') return 'Sign In'
  if (pathname === '/register') return 'Create Account'
  if (pathname === '/forgot-password') return 'Account Recovery'
  if (pathname === '/reset-password') return 'Reset Password'
  if (pathname === '/pending') return 'Awaiting Approval'
  if (pathname === '/settings') return 'Account Settings'
  if (pathname === '/dashboard') return 'Dashboard'
  if (pathname === '/tests') return 'Tests'
  if (/^\/tests\/[^/]+\/leaderboard$/.test(pathname)) return 'Leaderboard'
  if (/^\/tests\/[^/]+$/.test(pathname)) return 'Test'
  if (pathname === '/results') return 'My Results'
  if (/^\/results\/[^/]+$/.test(pathname)) return 'Result Details'
  if (pathname === '/bookmarks') return 'Bookmarks'
  if (pathname === '/admin') return 'Admin Dashboard'
  if (pathname === '/admin/tests') return 'Manage Tests'
  if (/^\/admin\/tests\/[^/]+$/.test(pathname)) return 'Test Details'
  if (pathname === '/admin/users') return 'Manage Users'
  if (pathname === '/') return DEFAULT_TITLE
  return 'Page Not Found'
}
