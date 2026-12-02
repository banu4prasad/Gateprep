import { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { getApiErrorDetail } from '@/lib/apiError'
import { exitFullscreenBestEffort } from '@/utils/fullscreen'
import { testAPI } from '../api/api'
import type { RefObject } from 'react'
import type { PracticeResult, TestQuestion } from '@/types/api'
type AttemptRefValue = { id: string | number }

const PRACTICE_RESULT_KEY_PREFIX = 'practice-result:'
const AUTO_SUBMIT_MAX_ATTEMPTS = 3
const AUTO_SUBMIT_RETRY_DELAY_MS = 500

function getErrorResponse(error: unknown): object | undefined {
  if (!error || typeof error !== 'object' || !('response' in error)) return undefined
  const response = error.response
  return response && typeof response === 'object' ? response : undefined
}

function getApiErrorStatus(error: unknown): number | undefined {
  const response = getErrorResponse(error)
  if (!response || !('status' in response)) return undefined
  return typeof response.status === 'number' ? response.status : undefined
}

function isRetryableSubmitError(error: unknown): boolean {
  const response = getErrorResponse(error)
  if (!response) return true
  const status = getApiErrorStatus(error)
  return status === 408 || (status !== undefined && status >= 500)
}

function persistPracticeResult(
  resultId: string | number,
  result: PracticeResult['result'],
): void {
  const key = `${PRACTICE_RESULT_KEY_PREFIX}${resultId}`
  let serialized: string
  try {
    serialized = JSON.stringify(result)
  } catch {
    return
  }

  try {
    sessionStorage.setItem(key, serialized)
  } catch {
    try {
      const oldKeys: string[] = []
      for (let i = 0; i < sessionStorage.length; i++) {
        const existingKey = sessionStorage.key(i)
        if (existingKey?.startsWith(PRACTICE_RESULT_KEY_PREFIX)) {
          oldKeys.push(existingKey)
        }
      }
      for (const oldKey of oldKeys) {
        sessionStorage.removeItem(oldKey)
      }
      sessionStorage.setItem(key, serialized)
    } catch {
      // Swallow storage quota/private-mode errors; result is still passed via router state.
    }
  }
}

export interface TestSubmissionParams {
  isPreview: boolean
  navigate: (to: string, options?: { state?: unknown; replace?: boolean }) => void
  attemptRef: RefObject<AttemptRefValue | null>
  answersRef: RefObject<Record<number, string | undefined>>
  questionsRef: RefObject<TestQuestion[]>
  timingsRef: RefObject<Record<number, number>>
  testIdRef: RefObject<string | number | undefined>
  submitLockRef: RefObject<boolean>
  commitNAT: () => void
  flushCurrentTiming: () => void
}
export interface TestSubmissionResult {
  submitting: boolean
  showConfirm: boolean
  setShowConfirm: React.Dispatch<React.SetStateAction<boolean>>
  submitLockRef: RefObject<boolean>
  doSubmit: (auto?: boolean) => void
  doSubmitRef: RefObject<(auto?: boolean) => Promise<void>>
  handleTimerExpire: () => void
}
export default function useTestSubmission({
  isPreview,
  navigate,
  attemptRef,
  answersRef,
  questionsRef,
  timingsRef,
  testIdRef,
  submitLockRef,
  commitNAT,
  flushCurrentTiming,
}: TestSubmissionParams): TestSubmissionResult {
  const [submitting, setSubmitting] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const mountedRef = useRef(true)
  const retryTimerRef = useRef<{ id: ReturnType<typeof setTimeout>; resolve: () => void } | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current.id)
        retryTimerRef.current.resolve()
        retryTimerRef.current = null
      }
    }
  }, [])

  const waitForRetryDelay = useCallback(
    (ms: number) =>
      new Promise<void>(resolve => {
        const id = setTimeout(() => {
          retryTimerRef.current = null
          resolve()
        }, ms)
        retryTimerRef.current = { id, resolve }
      }),
    [],
  )

  const doSubmitCore = useCallback(async (auto = false) => {
    if (submitLockRef.current) return
    submitLockRef.current = true
    setSubmitting(true)
    if (auto) setShowConfirm(false)

    if (isPreview) {
      exitFullscreenBestEffort()
      if (auto) toast('Time up! Auto-submitted preview.', { duration: 5000 })
      else toast.success('Preview submitted successfully! (No data saved)')
      submitLockRef.current = false
      setSubmitting(false)
      navigate(`/admin/tests/${testIdRef.current}`, { replace: true })
      return
    }

    commitNAT()
    flushCurrentTiming()

    const currentAttempt = attemptRef.current
    const currentAnswers = answersRef.current
    const currentQuestions = questionsRef.current
    const currentTimings = timingsRef.current

    if (!currentAttempt) {
      submitLockRef.current = false
      setSubmitting(false)
      return
    }

    const currentTestId = testIdRef.current
    if (currentTestId === undefined || currentTestId === null || currentTestId === '') {
      submitLockRef.current = false
      setSubmitting(false)
      toast.error('Unable to submit test: test identifier is required')
      return
    }

    const ans = currentQuestions.map(q => ({
      question_id: q.id,
      selected_answer: currentAnswers[q.id] || null,
      time_spent_seconds: currentTimings[q.id] || 0,
    }))
    const maxAttempts = auto ? AUTO_SUBMIT_MAX_ATTEMPTS : 1
    let hadRetryableFailure = false

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await testAPI.submitTest(currentTestId, currentAttempt.id, ans)
        if (!mountedRef.current) return
        exitFullscreenBestEffort()
        if (auto) toast('Time up! Auto-submitted.', { duration: 5000 })
        else toast.success('Test submitted successfully!')

        if (res.data?.persisted === false && res.data?.result) {
          const result = res.data.result
          const resultId = result.client_result_id || result.attempt_id || res.data.id
          persistPracticeResult(resultId, result)
          navigate(`/results/${resultId}`, { state: { result }, replace: true })
          return
        }

        navigate(`/results/${res.data.id}`, { replace: true })
        return
      } catch (err) {
        if (!mountedRef.current) return

        const alreadySubmittedAfterRetryableFailure =
          hadRetryableFailure &&
          getApiErrorStatus(err) === 400 &&
          getApiErrorDetail(err) === 'Already submitted'

        if (alreadySubmittedAfterRetryableFailure) {
          exitFullscreenBestEffort()
          toast('Time up! Auto-submitted.', { duration: 5000 })
          navigate(`/results/${currentAttempt.id}`, { replace: true })
          return
        }

        const shouldRetry =
          auto &&
          attempt < maxAttempts &&
          isRetryableSubmitError(err)

        if (shouldRetry) {
          hadRetryableFailure = true
          await waitForRetryDelay(AUTO_SUBMIT_RETRY_DELAY_MS)
          if (!mountedRef.current) return
          continue
        }

        toast.error(getApiErrorDetail(err) || 'Submit failed. Please try again.')
        submitLockRef.current = false
        setSubmitting(false)
        return
      }
    }
  }, [isPreview, navigate, attemptRef, answersRef, questionsRef, timingsRef, testIdRef, submitLockRef, commitNAT, flushCurrentTiming, waitForRetryDelay])

  const doSubmitRef = useRef<(auto?: boolean) => Promise<void>>(doSubmitCore)
  useEffect(() => { doSubmitRef.current = doSubmitCore }, [doSubmitCore])

  const doSubmit = useCallback((auto = false) => doSubmitRef.current(auto), [])
  const handleTimerExpire = useCallback(() => {
    doSubmitRef.current(true)
  }, [])

  return {
    submitting,
    showConfirm,
    setShowConfirm,
    submitLockRef,
    doSubmit,
    doSubmitRef,
    handleTimerExpire,
  }
}
