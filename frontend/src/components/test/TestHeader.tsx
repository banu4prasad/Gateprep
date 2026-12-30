import { AlertCircle, Calculator as CalcIcon, Check, Send, WifiOff } from 'lucide-react'
import clsx from 'clsx'
import Logo from '../shared/Logo'
import Spinner from '../shared/Spinner'
import ThemeToggle from '../shared/ThemeToggle'
import TimerDisplay from './TimerDisplay'
import type { AutosaveStatus } from '@/hooks/useTestAutosave'
import type { TestDetail } from '@/types/api'

export interface TestHeaderProps {
  attemptNumber: number | string | null
  autosaveStatus?: AutosaveStatus
  endTimeMs: number | null
  handleTimerExpire: () => void
  isBrowserOnly?: boolean
  lastSavedAt?: Date | null
  maxAttempts: number | string
  onSubmitClick: () => void
  setShowCalc: React.Dispatch<React.SetStateAction<boolean>>
  showCalc: boolean
  submitting: boolean
  test: TestDetail | null
  totalViolations: number
}

function formatSavedTime(date: Date | null | undefined): string {
  if (!date) return ''
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
}

function AutosaveIndicator({
  status,
  lastSavedAt,
  isBrowserOnly,
}: {
  status: AutosaveStatus
  lastSavedAt: Date | null | undefined
  isBrowserOnly: boolean
}): React.ReactElement | null {
  if (isBrowserOnly || status === 'practice') {
    return (
      <span
        role="status"
        aria-live="polite"
        title="Practice mode answers are kept in this browser until you submit."
        className="text-xs font-medium text-warning-text whitespace-nowrap inline-flex items-center gap-1"
      >
        Practice<span className="sr-only sm:not-sr-only"> · browser-only</span>
      </span>
    )
  }

  if (status === 'saving') {
    return (
      <span
        role="status"
        aria-live="polite"
        className="text-xs font-medium theme-header-muted whitespace-nowrap inline-flex items-center gap-1"
      >
        <Spinner size={12} /> <span className="sr-only sm:not-sr-only">Saving…</span>
      </span>
    )
  }

  if (status === 'saved') {
    const time = formatSavedTime(lastSavedAt)
    return (
      <span
        role="status"
        aria-live="polite"
        className="text-xs font-medium text-success-text whitespace-nowrap hidden sm:inline-flex items-center gap-1"
      >
        <Check size={12} aria-hidden="true" /> {time ? `Saved at ${time}` : 'Saved'}
      </span>
    )
  }

  if (status === 'offline') {
    return (
      <span
        role="status"
        aria-live="polite"
        title="You appear to be offline. Changes will retry automatically."
        className="text-xs font-medium text-warning-text whitespace-nowrap inline-flex items-center gap-1"
      >
        <WifiOff size={12} aria-hidden="true" />
        <span className="sr-only sm:not-sr-only">Offline (Retrying…)</span>
      </span>
    )
  }

  if (status === 'error') {
    return (
      <span
        role="status"
        aria-live="polite"
        title="Could not save answers right now. Will retry automatically."
        className="text-xs font-medium text-destructive whitespace-nowrap inline-flex items-center gap-1"
      >
        <AlertCircle size={12} aria-hidden="true" />
        <span className="sr-only sm:not-sr-only">Save failed (Retrying…)</span>
      </span>
    )
  }

  return null
}

export default function TestHeader({
  attemptNumber,
  autosaveStatus = 'idle',
  endTimeMs,
  handleTimerExpire,
  isBrowserOnly = false,
  lastSavedAt = null,
  maxAttempts,
  onSubmitClick,
  setShowCalc,
  showCalc,
  submitting,
  test,
  totalViolations,
}: TestHeaderProps): React.ReactElement {
  return (
    <div className="app-header flex items-center justify-between px-2 sm:px-4 h-12 border-b flex-shrink-0 theme-header-surface">
      <div className="flex items-center gap-2 mr-3 flex-shrink-0">
        <Logo size="xs" />
        <span className="text-foreground text-sm font-semibold truncate max-w-[200px] sm:max-w-xs md:max-w-md">
          {test?.title}
        </span>
      </div>

      <div className="flex items-center gap-2 flex-shrink-0 ml-2">
        <AutosaveIndicator
          status={autosaveStatus}
          lastSavedAt={lastSavedAt}
          isBrowserOnly={isBrowserOnly}
        />

        {attemptNumber && (
          <span className="text-xs font-medium hidden sm:block theme-header-muted">
            Attempt {attemptNumber}/{maxAttempts}
          </span>
        )}

        {totalViolations > 0 && (
          <span
            role="status"
            aria-live="polite"
            className="text-xs font-medium text-destructive inline-flex items-center gap-1 whitespace-nowrap"
          >
            <AlertCircle size={12} aria-hidden="true" className="sm:hidden" />
            {totalViolations}/3<span className="sr-only sm:not-sr-only"> Violations</span>
          </span>
        )}

        <ThemeToggle className="h-9 w-9 border theme-border" />

        <button
          type="button"
          onClick={() => setShowCalc(s => !s)}
          aria-label="Calculator"
          title="Calculator"
          className={clsx(
            'flex items-center justify-center h-9 w-9 rounded-md border transition-colors duration-200',
            showCalc
              ? 'bg-primary border-primary text-primary-foreground'
              : 'theme-border text-muted-foreground hover:text-foreground hover:border-muted-foreground'
          )}
        >
          <CalcIcon size={16} />
        </button>

        <TimerDisplay endTime={endTimeMs} onExpire={handleTimerExpire} />

        <button
          type="button"
          onClick={onSubmitClick}
          disabled={submitting}
          className="flex items-center gap-1 px-3 py-1 rounded bg-primary hover:bg-[var(--primary-hover)] text-primary-foreground text-xs font-medium transition-colors duration-200 disabled:bg-[var(--btn-disabled-bg)] disabled:text-[var(--btn-disabled-fg)] disabled:opacity-100"
        >
          {submitting ? <Spinner size={12} /> : <Send size={12} />} Submit
        </button>
      </div>
    </div>
  )
}
