import { Link, useLocation } from 'react-router-dom'
import Logo from './Logo'
import ThemeToggle from './ThemeToggle'
import { useAuth } from '../../context/AuthContext'
import {
  LogOut,
  LayoutDashboard,
  FlaskConical,
  Users,
  BookOpen,
  ClipboardList,
  Bookmark,
  Settings,
  Eye,
  Shield,
} from 'lucide-react'
import clsx from 'clsx'
import type { LucideIcon } from 'lucide-react'

interface NavItem {
  to: string
  label: string
  icon: LucideIcon
}

export default function Navbar(): React.ReactElement | null {
  const { user, logout, loading } = useAuth()
  const location = useLocation()
  const isAdmin = user?.role === 'admin'
  const isPendingUser = user?.role === 'user'
  const isOnAdminRoute = location.pathname.startsWith('/admin') || (isAdmin && location.pathname === '/settings')

  const adminLinks: NavItem[] = [
    { to: '/admin',           label: 'Dashboard', icon: LayoutDashboard },
    { to: '/admin/tests',     label: 'Tests',     icon: FlaskConical },
    { to: '/admin/users',     label: 'Users',     icon: Users },
  ]

  const aspirantLinks: NavItem[] = [
    { to: '/dashboard',  label: 'Dashboard', icon: LayoutDashboard },
    { to: '/tests',      label: 'Tests',     icon: BookOpen },
    { to: '/results',    label: 'Results',   icon: ClipboardList },
    { to: '/bookmarks',  label: 'Bookmarks', icon: Bookmark },
  ]

  const links: NavItem[] = isPendingUser
    ? []
    : isAdmin && isOnAdminRoute
      ? adminLinks
      : aspirantLinks
  const homePath = isAdmin ? '/admin' : isPendingUser ? '/pending' : '/dashboard'

  const isActive = (to: string): boolean =>
    location.pathname === to || (to !== '/admin' && to !== '/dashboard' && location.pathname.startsWith(to))

  return (
    <>
      {/* ── Desktop/Tablet Top Bar ────────────────────────────────── */}
      <nav aria-label="Main Navigation" className="app-header fixed top-0 left-0 right-0 z-50 h-14 flex items-center px-3 sm:px-4 gap-2 sm:gap-4 border-b bg-background/80 border-border backdrop-blur-md transition-colors duration-200">
        <Link to={homePath} className="flex items-center gap-2 mr-2 sm:mr-4 flex-shrink-0">
          <Logo size="sm" className="rounded-md" />
          <span className="font-bold text-foreground text-sm">GATEPrep</span>
        </Link>

        {/* Desktop nav links — hidden on mobile (shown in bottom nav instead) */}
        <div className="hidden sm:flex items-center gap-0.5 flex-1 overflow-x-auto">
          {!loading && isPendingUser && (
            <Link
              to="/pending"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap text-muted-foreground hover:text-foreground hover:bg-muted transition-colors duration-200"
            >
              Approval Status
            </Link>
          )}
          {!loading && links.map(({ to, label, icon: Icon }) => (
            <Link key={to} to={to} aria-current={isActive(to) ? 'page' : undefined} className={clsx(
              'flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors duration-200',
              isActive(to)
                ? 'bg-primary/10 text-primary'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted'
            )}>
              <Icon size={16} aria-hidden="true" /> <span>{label}</span>
            </Link>
          ))}
          {!loading && isAdmin && (
            <Link
              to={isOnAdminRoute ? '/dashboard' : '/admin'}
              className="ml-2 flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-card text-xs font-medium whitespace-nowrap text-primary hover:bg-primary/10 transition-colors duration-200"
            >
              {isOnAdminRoute ? (
                <>
                  <Eye size={15} aria-hidden="true" /> <span>Student View</span>
                </>
              ) : (
                <>
                  <Shield size={15} aria-hidden="true" /> <span>Back to Admin</span>
                </>
              )}
            </Link>
          )}
        </div>

        {/* Mobile spacer */}
        <div className="flex-1 sm:hidden" />

        <div className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
          {!loading && isAdmin && (
            <Link
              to={isOnAdminRoute ? '/dashboard' : '/admin'}
              aria-label={isOnAdminRoute ? 'Student View' : 'Back to Admin'}
              title={isOnAdminRoute ? 'Student View' : 'Back to Admin'}
              className="sm:hidden inline-flex items-center gap-1 px-2.5 h-9 rounded-md border border-border bg-card text-xs font-medium text-primary hover:bg-primary/10 transition-colors"
            >
              {isOnAdminRoute ? <Eye size={14} aria-hidden="true" /> : <Shield size={14} aria-hidden="true" />}
              <span>{isOnAdminRoute ? 'Student' : 'Admin'}</span>
            </Link>
          )}
          <ThemeToggle className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center sm:p-1.5" />
          <Link
            to="/settings"
            title="Account settings"
            aria-label="Account settings"
            aria-current={location.pathname === '/settings' ? 'page' : undefined}
            className={clsx(
              'min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-2 sm:p-1.5 rounded-md transition-colors',
              location.pathname === '/settings'
                ? 'bg-primary/10 text-primary'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted',
            )}
          >
            <Settings size={15} aria-hidden="true" />
          </Link>
          {loading ? (
            <div className="hidden sm:flex flex-col gap-1.5 items-end mx-1">
              <div className="h-3 w-20 bg-muted rounded animate-pulse" aria-hidden="true" />
              <div className="h-2 w-14 bg-muted rounded animate-pulse" aria-hidden="true" />
            </div>
          ) : (
            <div className="text-right hidden sm:block">
              <p className="text-xs font-medium text-foreground leading-none">{user?.full_name}</p>
              <p className="text-xs text-muted-foreground capitalize">{user?.role}</p>
            </div>
          )}
          <button onClick={logout}
            title="Log out"
            aria-label="Log out"
            className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center p-2 sm:p-1.5 rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors">
            <LogOut size={14} aria-hidden="true" />
          </button>
        </div>
      </nav>

      {/* ── Mobile Bottom Navigation ──────────────────────────────── */}
      {links.length > 0 && (
        <nav aria-label="Mobile Navigation" className="mobile-bottom-nav sm:hidden flex items-center justify-around px-2 bg-background/80 border-border backdrop-blur-md transition-colors duration-200">
          {!loading && links.map(({ to, label, icon: Icon }) => (
            <Link
              key={to}
              to={to}
              aria-current={isActive(to) ? 'page' : undefined}
              className={clsx(
                'flex flex-col items-center justify-center gap-1 py-2 px-3 min-h-[44px] min-w-[64px] rounded-2xl transition-all duration-200',
                isActive(to)
                  ? 'bg-primary/15 text-primary scale-105'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
              )}
            >
              <Icon size={20} strokeWidth={isActive(to) ? 2.5 : 1.8} aria-hidden="true" />
              <span className="text-[11px] font-medium leading-none">{label}</span>
            </Link>
          ))}
        </nav>
      )}
    </>
  )
}
