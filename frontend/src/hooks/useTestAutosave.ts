import { useEffect, useRef } from 'react'
import { testAPI } from '../api/api'
import type { RefObject } from 'react'
import type { AttemptStart } from '@/types/api'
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
    autoSaveRef.current = setInterval(() => {
      if (submitLockRef.current) return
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
      testAPI.saveAnswers(testId, attemptId, ans).catch(() => {})
    }, 30000)
    return () => {
      if (autoSaveRef.current) clearInterval(autoSaveRef.current)
    }
  }, [attempt, isPreview, answersRef, timingsRef, attemptRef, testIdRef, submitLockRef])

  return { autoSaveRef }
}
