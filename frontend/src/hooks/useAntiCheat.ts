import { useEffect, useRef } from 'react'
import toast from 'react-hot-toast'
import { testAPI } from '../api/api'
import type { RefObject, Dispatch, SetStateAction } from 'react'
import type { ViolationUpdate } from '@/types/api'

type Identifier = string | number | null | undefined

const VIOLATION_PERSIST_TIMEOUT_MS = 2000

const TEXT_INPUT_TYPES = new Set([
  'text',
  'search',
  'url',
  'tel',
  'email',
  'password',
  'number',
])

function isTextEditableTarget(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true
  if (target instanceof HTMLInputElement) {
    return TEXT_INPUT_TYPES.has(target.type.toLowerCase())
  }
  return false
}

interface ViolationIdentifiers {
  testId: string | number
  attemptId: string | number
}

function getIdentifiers(testId: Identifier, attemptId: Identifier): ViolationIdentifiers | null {
  if (
    testId === undefined || testId === null || testId === '' ||
    attemptId === undefined || attemptId === null || attemptId === ''
  ) {
    return null
  }

  return { testId, attemptId }
}

async function submitAfterViolationPersist(
  request: Promise<unknown>,
  isCancelled: () => boolean,
  pendingCleanups: Set<() => void>,
  autoSubmitPendingRef: RefObject<boolean>,
  doSubmitRef: RefObject<(auto?: boolean) => void>,
): Promise<void> {
  let timeoutId: ReturnType<typeof window.setTimeout> | undefined
  const clearTimer = () => {
    if (timeoutId !== undefined) {
      window.clearTimeout(timeoutId)
      timeoutId = undefined
    }
  }
  const cleanup = () => {
    clearTimer()
    autoSubmitPendingRef.current = false
  }
  const settled = Promise.resolve(request).then(() => undefined, () => undefined)
  const timedOut = new Promise<void>(resolve => {
    timeoutId = window.setTimeout(resolve, VIOLATION_PERSIST_TIMEOUT_MS)
  })
  pendingCleanups.add(cleanup)

  try {
    await Promise.race([settled, timedOut])
  } finally {
    clearTimer()
    pendingCleanups.delete(cleanup)
    if (!isCancelled()) {
      autoSubmitPendingRef.current = false
    }
  }

  if (!isCancelled()) {
    doSubmitRef.current(true)
  }
}

interface DispatchViolationParams {
  identifiers: ViolationIdentifiers
  next: number
  payload: ViolationUpdate
  autoSubmitToast: string
  practiceToast: string
  onWarning: () => void
  onPracticeWarning?: () => void
  isPreview: boolean
  isPracticeReattempt: boolean
  isCancelled: () => boolean
  pendingCleanups: Set<() => void>
  autoSubmitPendingRef: RefObject<boolean>
  doSubmitRef: RefObject<(auto?: boolean) => void>
}

function dispatchViolation({
  identifiers,
  next,
  payload,
  autoSubmitToast,
  practiceToast,
  onWarning,
  onPracticeWarning,
  isPreview,
  isPracticeReattempt,
  isCancelled,
  pendingCleanups,
  autoSubmitPendingRef,
  doSubmitRef,
}: DispatchViolationParams): void {
  if (next >= 3) {
    if (isPracticeReattempt && !isPreview) {
      toast.error(practiceToast)
      onPracticeWarning?.()
      testAPI.updateViolations(identifiers.testId, identifiers.attemptId, payload).catch(() => {})
      return
    }
    toast.error(autoSubmitToast)
    if (isPreview) {
      doSubmitRef.current(true)
      return
    }
    let request: Promise<unknown>
    try {
      request = testAPI.updateViolations(identifiers.testId, identifiers.attemptId, payload)
    } catch {
      if (!isCancelled()) doSubmitRef.current(true)
      return
    }
    autoSubmitPendingRef.current = true
    void submitAfterViolationPersist(
      request,
      isCancelled,
      pendingCleanups,
      autoSubmitPendingRef,
      doSubmitRef,
    )
    return
  }

  onWarning()
  if (!isPreview) {
    testAPI.updateViolations(identifiers.testId, identifiers.attemptId, payload).catch(() => {})
  }
}

export interface AntiCheatParams {
  attemptNumber?: number | string | null
  attemptRef: RefObject<{ id: number | string } | null>
  doSubmitRef: RefObject<(auto?: boolean) => void>
  fsViolRef: RefObject<number>
  isPreview: boolean
  loadedRef: RefObject<boolean>
  setFsViolations: Dispatch<SetStateAction<number>>
  setShowFsWarning: Dispatch<SetStateAction<boolean>>
  setTabViolations: Dispatch<SetStateAction<number>>
  submitLockRef: RefObject<boolean>
  tabViolRef: RefObject<number>
  testIdRef: RefObject<string | number | undefined>
}
export default function useAntiCheat({
  attemptNumber,
  attemptRef,
  doSubmitRef,
  fsViolRef,
  isPreview,
  loadedRef,
  setFsViolations,
  setShowFsWarning,
  setTabViolations,
  submitLockRef,
  tabViolRef,
  testIdRef,
}: AntiCheatParams): void {
  const isPracticeReattempt = Number(attemptNumber) > 1
  const fullscreenExitTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const autoSubmitPendingRef = useRef(false)

  useEffect(() => {
    let cancelled = false
    const pendingCleanups = new Set<() => void>()

    const recordFullscreenViolation = () => {
      fullscreenExitTimeoutRef.current = null
      if (submitLockRef.current || autoSubmitPendingRef.current) return
      if (document.fullscreenElement) return
      const identifiers = getIdentifiers(testIdRef.current, attemptRef.current?.id)
      if (!identifiers) return

      const next = fsViolRef.current + 1
      fsViolRef.current = next
      setFsViolations(next)

      dispatchViolation({
        identifiers,
        next,
        payload: { fullscreen_violations: next },
        autoSubmitToast: '3 fullscreen violations - auto submitting!',
        practiceToast: `Practice mode: ${next} fullscreen exits recorded (no auto-submit).`,
        onWarning: () => setShowFsWarning(true),
        onPracticeWarning: () => setShowFsWarning(true),
        isPreview,
        isPracticeReattempt,
        isCancelled: () => cancelled,
        pendingCleanups,
        autoSubmitPendingRef,
        doSubmitRef,
      })
    }

    const handleFsChange = () => {
      if (document.fullscreenElement) {
        if (fullscreenExitTimeoutRef.current) {
          window.clearTimeout(fullscreenExitTimeoutRef.current)
          fullscreenExitTimeoutRef.current = null
        }
        return
      }
      if (submitLockRef.current || autoSubmitPendingRef.current) return
      if (!getIdentifiers(testIdRef.current, attemptRef.current?.id)) return
      if (!loadedRef.current) return

      if (fullscreenExitTimeoutRef.current) {
        window.clearTimeout(fullscreenExitTimeoutRef.current)
        fullscreenExitTimeoutRef.current = null
      }
      fullscreenExitTimeoutRef.current = window.setTimeout(recordFullscreenViolation, 250)
    }

    document.addEventListener('fullscreenchange', handleFsChange)
    return () => {
      cancelled = true
      for (const clean of pendingCleanups) clean()
      pendingCleanups.clear()
      document.removeEventListener('fullscreenchange', handleFsChange)
      if (fullscreenExitTimeoutRef.current) {
        window.clearTimeout(fullscreenExitTimeoutRef.current)
        fullscreenExitTimeoutRef.current = null
      }
    }
  }, [attemptRef, doSubmitRef, fsViolRef, isPracticeReattempt, isPreview, loadedRef, setFsViolations, setShowFsWarning, submitLockRef, testIdRef])

  useEffect(() => {
    let cancelled = false
    const pendingCleanups = new Set<() => void>()

    const handleVisibility = () => {
      if (submitLockRef.current || autoSubmitPendingRef.current) return
      const identifiers = getIdentifiers(testIdRef.current, attemptRef.current?.id)
      if (!identifiers) return
      if (!document.hidden || !loadedRef.current) return

      if (fullscreenExitTimeoutRef.current) {
        window.clearTimeout(fullscreenExitTimeoutRef.current)
        fullscreenExitTimeoutRef.current = null
      }

      const next = tabViolRef.current + 1
      tabViolRef.current = next
      setTabViolations(next)

      dispatchViolation({
        identifiers,
        next,
        payload: { tab_violations: next },
        autoSubmitToast: '3 tab violations - auto submitting!',
        practiceToast: `Practice mode: ${next} tab switches recorded (no auto-submit).`,
        onWarning: () => toast(`Tab switch detected! Warning ${next}/3`, { duration: 3000 }),
        isPreview,
        isPracticeReattempt,
        isCancelled: () => cancelled,
        pendingCleanups,
        autoSubmitPendingRef,
        doSubmitRef,
      })
    }

    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      cancelled = true
      for (const clean of pendingCleanups) clean()
      pendingCleanups.clear()
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [attemptRef, doSubmitRef, isPracticeReattempt, isPreview, loadedRef, setTabViolations, submitLockRef, tabViolRef, testIdRef])

  useEffect(() => {
    if (isPreview) return

    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!attemptRef.current) return
      event.preventDefault()
      event.returnValue = ''
    }

    window.addEventListener('beforeunload', warnBeforeUnload)
    return () => window.removeEventListener('beforeunload', warnBeforeUnload)
  }, [attemptRef, isPreview])

  useEffect(() => {
    if (isPreview) return

    const prevent = (event: Event) => event.preventDefault()
    const preventPaste = (event: Event) => {
      if (isTextEditableTarget(event.target)) return
      event.preventDefault()
    }
    const preventKeys = (event: KeyboardEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      const key = event.key.toLowerCase()
      if ((key === 'a' || key === 'v') && isTextEditableTarget(event.target)) {
        return
      }
      if (['c', 'v', 'a', 'u'].includes(key)) {
        event.preventDefault()
      }
    }

    document.addEventListener('contextmenu', prevent)
    document.addEventListener('copy', prevent)
    document.addEventListener('cut', prevent)
    document.addEventListener('paste', preventPaste)
    document.addEventListener('keydown', preventKeys)
    return () => {
      document.removeEventListener('contextmenu', prevent)
      document.removeEventListener('copy', prevent)
      document.removeEventListener('cut', prevent)
      document.removeEventListener('paste', preventPaste)
      document.removeEventListener('keydown', preventKeys)
    }
  }, [isPreview])
}
