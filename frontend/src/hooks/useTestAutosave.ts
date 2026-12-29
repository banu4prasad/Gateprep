import { useEffect, useRef, useState } from 'react'
import { testAPI } from '../api/api'
import { API_BASE_URL } from '../api/client'
import type { RefObject } from 'react'
type AttemptRefValue = { id: string | number }

const AUTOSAVE_INTERVAL_MS = 30_000
const KEEPALIVE_MAX_BYTES = 60 * 1024

export type AutosaveStatus =
  | 'idle'
  | 'saving'
  | 'saved'
  | 'error'
  | 'offline'
  | 'practice'

export interface TestAutosaveParams {
  attempt: AttemptRefValue | null
  attemptNumber?: number | string | null
  isPreview: boolean
  answersRef: RefObject<Record<number, string | undefined>>
  timingsRef: RefObject<Record<number, number>>
  attemptRef: RefObject<AttemptRefValue | null>
  testIdRef: RefObject<string | number | undefined>
  submitLockRef: RefObject<boolean>
}
export interface TestAutosaveResult {
  autoSaveRef: RefObject<ReturnType<typeof setInterval> | null>
  saveStatus: AutosaveStatus
  lastSavedAt: Date | null
  isBrowserOnly: boolean
}

function isPracticeBrowserOnlyMessage(message: unknown): boolean {
  return typeof message === 'string' && message.toLowerCase().includes('browser')
}

function hasValidId(value: string | number | null | undefined): value is string | number {
  return value !== undefined && value !== null && value !== ''
}

function isNavigatorOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

export default function useTestAutosave({
  attempt,
  attemptNumber,
  isPreview,
  answersRef,
  timingsRef,
  attemptRef,
  testIdRef,
  submitLockRef,
}: TestAutosaveParams): TestAutosaveResult {
  const autoSaveRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const latestRefs = useRef({
    answersRef,
    timingsRef,
    attemptRef,
    testIdRef,
    submitLockRef,
  })
  useEffect(() => {
    latestRefs.current = {
      answersRef,
      timingsRef,
      attemptRef,
      testIdRef,
      submitLockRef,
    }
  })

  const attemptKey = attempt?.id ?? null
  const isPracticeReattempt = Number(attemptNumber) > 1
  const initialBrowserOnly = isPreview || isPracticeReattempt

  const [saveStatus, setSaveStatus] = useState<AutosaveStatus>(
    initialBrowserOnly ? 'practice' : 'idle',
  )
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null)
  const [isBrowserOnly, setIsBrowserOnly] = useState<boolean>(initialBrowserOnly)

  useEffect(() => {
    setIsBrowserOnly(initialBrowserOnly)
    setSaveStatus(initialBrowserOnly ? 'practice' : 'idle')
    setLastSavedAt(null)
  }, [attemptKey, initialBrowserOnly])

  useEffect(() => {
    if (attemptKey === null || initialBrowserOnly) return
    // Per-effect state, so it resets whenever the attempt changes.
    // The server treats every save as a complete snapshot, so an unchanged
    // snapshot is safe to skip. Overlapping saves can race on the
    // (attempt_id, question_id) unique constraint, so only one is in flight.
    let active = true
    let inFlight = false
    let browserOnly = false
    let lastSavedSnapshot: string | null = null

    const buildSnapshot = () => {
      const refs = latestRefs.current
      const testId = refs.testIdRef.current
      const attemptId = refs.attemptRef.current?.id
      if (!hasValidId(testId) || !hasValidId(attemptId)) return null

      const ans = Object.entries(refs.answersRef.current)
        .filter(([, selectedAnswer]) => typeof selectedAnswer === 'string' && selectedAnswer.trim())
        .map(([qid, sel]) => ({
          question_id: +qid,
          selected_answer: sel,
          time_spent_seconds: refs.timingsRef.current[+qid] || 0,
        }))
      return { testId, attemptId, ans, snapshot: JSON.stringify(ans) }
    }

    const markFailure = () => {
      if (!active) return
      setSaveStatus(isNavigatorOffline() ? 'offline' : 'error')
    }

    const markSuccess = (message: unknown, snapshot: string) => {
      lastSavedSnapshot = snapshot
      if (!active) return
      if (isPracticeBrowserOnlyMessage(message)) {
        browserOnly = true
        setIsBrowserOnly(true)
        setSaveStatus('practice')
        return
      }
      setIsBrowserOnly(false)
      setLastSavedAt(new Date())
      setSaveStatus('saved')
    }

    const saveNow = () => {
      if (latestRefs.current.submitLockRef.current || inFlight || browserOnly) return
      const current = buildSnapshot()
      if (!current || current.snapshot === lastSavedSnapshot) return

      inFlight = true
      if (active) setSaveStatus('saving')
      testAPI.saveAnswers(current.testId, current.attemptId, current.ans)
        .then((res) => { markSuccess(res?.data?.message, current.snapshot) })
        .catch(() => { markFailure() })
        .finally(() => { inFlight = false })
    }

    const saveKeepalive = () => {
      if (latestRefs.current.submitLockRef.current || inFlight || browserOnly) return
      const current = buildSnapshot()
      if (!current || current.snapshot === lastSavedSnapshot) return
      if (typeof fetch !== 'function') {
        saveNow()
        return
      }
      const body = JSON.stringify({ answers: current.ans })
      if (utf8ByteLength(body) > KEEPALIVE_MAX_BYTES) return

      inFlight = true
      if (active) setSaveStatus('saving')
      const baseUrl = API_BASE_URL.replace(/\/+$/, '')
      fetch(
        `${baseUrl}/tests/${current.testId}/attempt/${current.attemptId}/save`,
        {
          method: 'POST',
          keepalive: true,
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body,
        },
      )
        .then(async (res) => {
          if (!res.ok) {
            markFailure()
            return
          }
          const data: unknown = await res.json().catch(() => null)
          const message =
            data && typeof data === 'object' && 'message' in data
              ? data.message
              : undefined
          markSuccess(message, current.snapshot)
        })
        .catch(() => { markFailure() })
        .finally(() => { inFlight = false })
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        saveKeepalive()
      }
    }
    const handleBeforeUnload = () => {
      saveKeepalive()
    }
    const handleOffline = () => {
      if (active && !browserOnly) setSaveStatus('offline')
    }
    const handleOnline = () => {
      if (!active || browserOnly || latestRefs.current.submitLockRef.current || inFlight) return
      const current = buildSnapshot()
      if (!current || current.snapshot === lastSavedSnapshot) {
        setSaveStatus(lastSavedSnapshot !== null ? 'saved' : 'idle')
        return
      }
      saveNow()
    }

    autoSaveRef.current = setInterval(saveNow, AUTOSAVE_INTERVAL_MS)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('beforeunload', handleBeforeUnload)
    window.addEventListener('offline', handleOffline)
    window.addEventListener('online', handleOnline)

    return () => {
      active = false
      if (autoSaveRef.current) clearInterval(autoSaveRef.current)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('beforeunload', handleBeforeUnload)
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('online', handleOnline)
    }
  }, [attemptKey, initialBrowserOnly])

  return { autoSaveRef, saveStatus, lastSavedAt, isBrowserOnly }
}
