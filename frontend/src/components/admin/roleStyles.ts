import type { AdminUser } from '@/types/api'

export type { AdminRole } from '@/types/api'
import type { AdminRole } from '@/types/api'
export type ManagedAdminUser = Omit<AdminUser, 'role'> & { role: AdminRole; created_at: string }

export const ROLE_STYLE = {
  admin: 'bg-sky-500/10 text-info-text border-sky-500/20',
  aspirant: 'bg-green-500/10 text-success-text border-green-500/20',
  user: 'bg-amber-500/10 text-warning-text border-amber-500/20',
} satisfies Record<AdminRole, string>

export const ROLE_ACTION_STYLE = {
  makeAspirant: 'bg-green-500/10 border border-green-500/20 text-success-text hover:bg-green-500/20',
  makeUser: 'bg-amber-500/10 border border-amber-500/20 text-warning-text hover:bg-amber-500/20',
  removeRole: 'bg-slate-200 dark:bg-slate-700/50 border border-slate-300 dark:border-slate-600/50 text-muted-foreground hover:bg-slate-300 dark:hover:bg-slate-700',
  makeAdmin: 'bg-sky-500/10 border border-sky-500/20 text-info-text hover:bg-sky-500/20',
} as const

export const USER_STATUS_STYLE = {
  active: 'bg-green-500/10 text-success-text border-green-500/20',
  inactive: 'bg-red-500/10 text-destructive border-red-500/20',
} as const
