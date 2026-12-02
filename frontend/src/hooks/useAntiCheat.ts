import { useEffect, useRef } from 'react'
import toast from 'react-hot-toast'
import { testAPI } from '../api/api'
import type { RefObject, Dispatch, SetStateAction } from 'react'
import type { ViolationUpdate } from '@/types/api'

type Identifier = string | number | null | undefined

const VIOLATION_PERSIST_TIMEOUT_MS = 2000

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
  doSubmitRef: RefObject<(auto?: boolean) => void>,
): Promise<void> {
  let timeoutId: ReturnType<typeof window.setTimeout> | undefined
  const clearTimer = () => {
    if (timeoutId !== undefined) {
      window.clearTimeout(timeoutId)
      timeoutId = undefined
    }
  }
  const settled = Promise.resolve(request).then(() => undefined, () => undefined)
  const timedOut = new Promise<void>(resolve => {
    timeoutId = window.setTimeout(resolve, VIOLATION_PERSIST_TIMEOUT_MS)
  })
  pendingCleanups.add(clearTimer)

  try {
    await Promise.race([settled, timedOut])
  } finally {
    clearTimer()
    pendingCleanups.delete(clearTimer)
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
  onWarning: () => void
  isPreview: boolean
  isCancelled: () => boolean
  pendingCleanups: Set<() => void>
  doSubmitRef: RefObject<(auto?: boolean) => void>
}

function dispatchViolation({
  identifiers,
  next,
  payload,
  autoSubmitToast,
  onWarning,
  isPreview,
  isCancelled,
  pendingCleanups,
  doSubmitRef,
}: DispatchViolationParams): void {
  if (next >= 3) {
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
    void submitAfterViolationPersist(request, isCancelled, pendingCleanups, doSubmitRef)
    return
  }

  onWarning()
  if (!isPreview) {
    testAPI.updateViolations(identifiers.testId, identifiers.attemptId, payload).catch(() => {})
  }
}

export interface AntiCheatParams {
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
  const fullscreenExitTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    let cancelled = false
    const pendingCleanups = new Set<() => void>()

    const recordFullscreenViolation = () => {
      fullscreenExitTimeoutRef.current = null
      if (submitLockRef.current) return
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
        onWarning: () => setShowFsWarning(true),
        isPreview,
        isCancelled: () => cancelled,
        pendingCleanups,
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
      if (submitLockRef.current) return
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
  }, [attemptRef, doSubmitRef, fsViolRef, isPreview, loadedRef, setFsViolations, setShowFsWarning, submitLockRef, testIdRef])

  useEffect(() => {
    let cancelled = false
    const pendingCleanups = new Set<() => void>()

    const handleVisibility = () => {
      if (submitLockRef.current) return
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
        onWarning: () => toast(`Tab switch detected! Warning ${next}/3`, { duration: 3000 }),
        isPreview,
        isCancelled: () => cancelled,
        pendingCleanups,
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
  }, [attemptRef, doSubmitRef, isPreview, loadedRef, setTabViolations, submitLockRef, tabViolRef, testIdRef])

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
    const preventKeys = (event: KeyboardEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      const key = event.key.toLowerCase()
      if (
        key === 'a' &&
        (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
      ) {
        return
      }
      if (['c', 'v', 'a', 'u'].includes(key)) {
        event.preventDefault()
      }
    }

    document.addEventListener('contextmenu', prevent)
    document.addEventListener('copy', prevent)
    document.addEventListener('cut', prevent)
    document.addEventListener('paste', prevent)
    document.addEventListener('keydown', preventKeys)
    return () => {
      document.removeEventListener('contextmenu', prevent)
      document.removeEventListener('copy', prevent)
      document.removeEventListener('cut', prevent)
      document.removeEventListener('paste', prevent)
      document.removeEventListener('keydown', preventKeys)
    }
  }, [isPreview])
}
