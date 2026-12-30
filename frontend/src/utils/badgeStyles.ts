export const BADGE_COLORS = {
  green: 'bg-green-500/10 text-success-text border-green-500/20',
  red: 'bg-red-500/10 text-destructive border-red-500/20',
  amber: 'bg-amber-500/10 text-warning-text border-amber-500/20',
  sky: 'bg-sky-500/10 text-info-text border-sky-500/20',
  purple: 'bg-purple-500/10 text-[var(--marked-text)] border-purple-500/20',
  slate: 'bg-slate-200 dark:bg-slate-700/50 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-600/50',
} as const

export const QUESTION_TYPE_BADGE: Record<string, string> = {
  mcq: BADGE_COLORS.sky,
  msq: BADGE_COLORS.amber,
  nat: BADGE_COLORS.green,
  default: 'bg-muted text-muted-foreground border-border',
}

export const ALERT_BOX = {
  success: 'bg-green-500/10 border-green-500/20 text-success-text',
  error: 'bg-red-500/10 border-red-500/20 text-destructive',
  warning: 'bg-amber-500/10 border-amber-500/20 text-warning-text',
  info: 'bg-sky-500/10 border-sky-500/20 text-info-text',
} as const
