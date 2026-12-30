const DATE_FORMATTER_IN = new Intl.DateTimeFormat('en-IN', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
})

const DATE_TIME_FORMATTER_IN = new Intl.DateTimeFormat('en-IN', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})

/** Formats an ISO/date input as day-first `en-IN` date (e.g. `14 Feb 2025`), or `—` when invalid. */
export function formatDateIN(value: string | Date | null | undefined): string {
  if (!value) return '—'
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return DATE_FORMATTER_IN.format(date)
}

/** Formats an ISO/date input as day-first `en-IN` date and time, or `—` when invalid. */
export function formatDateTimeIN(value: string | Date | null | undefined): string {
  if (!value) return '—'
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return DATE_TIME_FORMATTER_IN.format(date)
}
