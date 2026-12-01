import { useEffect, useRef } from 'react'
import { testAPI } from '../api/api'
import type { RefObject } from 'react'
type AttemptRefValue = { id: string | number }

export interface TestAutosaveParams {
  attempt: AttemptRefValue | null
  isPreview: boolean
  answersRef: RefObject<Record<number, string | undefined>>
  timingsRef: RefObject<Record<number, number>>
  attemptRef: RefObject<AttemptRefValue | null>
  testIdRef: RefObject<string | number | undefined>
  submitLockRef: RefObject<boolean>
}
export interface TestAutosaveResult {
  autoSaveRef: RefObject<ReturnType<typeof setInterval> | null>
}
export default function useTestAutosave({
  attempt,
  isPreview,
  answersRef,
  timingsRef,
  attemptRef,
  testIdRef,
  submitLockRef,
}: TestAutosaveParams): TestAutosaveResult {
  const autoSaveRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    if (!attempt || isPreview) return
    // Per-effect state, so it resets whenever the attempt changes.
    // The server treats every save as a complete snapshot, so an unchanged
    // snapshot is safe to skip. Overlapping saves can race on the
    // (attempt_id, question_id) unique constraint, so only one is in flight.
    let inFlight = false
    let lastSavedSnapshot: string | null = null
    autoSaveRef.current = setInterval(() => {
      if (submitLockRef.current || inFlight) return
      const testId = testIdRef.current
      const attemptId = attemptRef.current?.id
      if (
        testId === undefined || testId === null || testId === '' ||
        attemptId === undefined || attemptId === null || attemptId === ''
      ) return

      const ans = Object.entries(answersRef.current)
        .filter(([, selectedAnswer]) => typeof selectedAnswer === 'string' && selectedAnswer.trim())
        .map(([qid, sel]) => ({
          question_id: +qid,
          selected_answer: sel,
          time_spent_seconds: timingsRef.current[+qid] || 0,
        }))

      const snapshot = JSON.stringify(ans)
      if (snapshot === lastSavedSnapshot) return

      inFlight = true
      testAPI.saveAnswers(testId, attemptId, ans)
        .then(() => { lastSavedSnapshot = snapshot })
        .catch(() => {})
        .finally(() => { inFlight = false })
    }, 30000)
    return () => {
      if (autoSaveRef.current) clearInterval(autoSaveRef.current)
    }
  }, [attempt, isPreview, answersRef, timingsRef, attemptRef, testIdRef, submitLockRef])

  return { autoSaveRef }
}
