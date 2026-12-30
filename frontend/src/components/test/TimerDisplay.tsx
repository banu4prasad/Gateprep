import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { AlertTriangle } from 'lucide-react'
import clsx from 'clsx'
import { formatTime, TIMER_WARNINGS } from '../../utils/testEngineUtils'

export interface TimerDisplayProps {
  endTime: number | null | undefined
  onExpire: () => void
  announceWarnings?: boolean
  className?: string
  lowClassName?: string
  normalClassName?: string
}

export default function TimerDisplay({
  endTime,
  onExpire,
  announceWarnings = true,
  className = 'flex items-center gap-1.5 px-3 py-1 rounded font-mono font-bold text-sm border',
  lowClassName = 'bg-destructive/20 border-destructive/50 text-destructive timer-critical',
  normalClassName = 'bg-muted theme-border text-foreground',
}: TimerDisplayProps): React.ReactElement {
  const getRemaining = useCallback(
    () => typeof endTime === 'number' && Number.isFinite(endTime) ? Math.max(0, endTime - performance.now()) : null,
    [endTime]
  )
  const [remaining, setRemaining] = useState(getRemaining)
  const [announcement, setAnnouncement] = useState('')
  const expiredRef = useRef(false)
  const warnedRef = useRef<Set<number>>(new Set())

  useEffect(() => {
    if (typeof endTime !== 'number' || !Number.isFinite(endTime)) {
      setRemaining(null)
      setAnnouncement('')
      return
    }

    expiredRef.current = false
    warnedRef.current = new Set()
    setAnnouncement('')

    const timer = setInterval(() => {
      const left = Math.max(0, endTime - performance.now())

      setRemaining(left)

      const minsLeft = Math.ceil(left / 60000)
      if (announceWarnings && TIMER_WARNINGS.includes(minsLeft) && !warnedRef.current.has(minsLeft) && left > 1000) {
        warnedRef.current.add(minsLeft)
        if (minsLeft === 5 || minsLeft === 1) {
          const message = minsLeft === 1 ? '1 minute remaining!' : `${minsLeft} minutes remaining`
          setAnnouncement(message)
          toast(message, { duration: 4000 })
        }
      }

      if (left <= 0 && !expiredRef.current) {
        expiredRef.current = true
        setAnnouncement('Time expired')
        clearInterval(timer)
        onExpire()
      }
    }, 1000)

    const left = Math.max(0, endTime - performance.now())
    setRemaining(left)

    return () => clearInterval(timer)
  }, [endTime, onExpire, announceWarnings])

  const isLow = remaining !== null && remaining < 5 * 60 * 1000
  const formatted = formatTime(remaining)

  return (
    <>
      <div
        role="timer"
        aria-live="off"
        aria-label={isLow ? `Time remaining ${formatted}, low time warning` : `Time remaining ${formatted}`}
        className={clsx('inline-flex items-center gap-1', className, isLow ? lowClassName : normalClassName)}
      >
        {isLow && <AlertTriangle size={14} aria-hidden="true" className="shrink-0" />}
        <span>{formatted}</span>
        {isLow && <span className="sr-only">Low time</span>}
      </div>
      <span role="alert" aria-live="assertive" className="sr-only">
        {announcement}
      </span>
    </>
  )
}
