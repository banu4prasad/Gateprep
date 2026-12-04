import { act, renderHook, waitFor } from '@testing-library/react'
import { useRef, useState } from 'react'
import { AxiosHeaders } from 'axios'
import { afterEach, describe, expect, it, vi } from 'vitest'
import toast from 'react-hot-toast'
import { exitFullscreenBestEffort } from '@/utils/fullscreen'
import { testAPI } from '../api/api'
import useTestAnswerState from './useTestAnswerState'
import useTestSubmission from './useTestSubmission'
import type { ApiResponse, PracticeResult, SubmitResult } from '@/types/api'
import type { TestQuestion } from '@/types/api'
import type { TestSubmissionParams } from './useTestSubmission'

vi.mock('../api/api', () => ({
  testAPI: { submitTest: vi.fn() },
}))

vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}))

vi.mock('@/utils/fullscreen', () => ({
  exitFullscreenBestEffort: vi.fn(),
}))

function apiResponse<T>(data: T): ApiResponse<T> {
  return {
    data,
    status: 200,
    statusText: 'OK',
    headers: {},
    config: { headers: new AxiosHeaders() },
  }
}

function createOptions(overrides: Partial<TestSubmissionParams> = {}): TestSubmissionParams {
  return {
    isPreview: false,
    navigate: vi.fn(),
    attemptRef: { current: { id: 3 } },
    answersRef: { current: {} },
    questionsRef: { current: [] },
    timingsRef: { current: {} },
    testIdRef: { current: 7 },
    submitLockRef: { current: false },
    commitNAT: vi.fn(),
    flushCurrentTiming: vi.fn(),
    ...overrides,
  }
}

const missingTestIds: Array<TestSubmissionParams['testIdRef']['current']> = [undefined, '']

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  sessionStorage.clear()
})

function createPersistedResult(id = 9): SubmitResult {
  return {
    id,
    test_id: 7,
    status: 'submitted',
    started_at: null,
    submitted_at: '2026-01-01T10:00:00Z',
    score: 1,
    total_marks: 1,
    tab_violations: 0,
    fullscreen_violations: 0,
    persisted: true,
  }
}

function createPracticeResult(id = 'practice-3'): PracticeResult {
  return {
    id,
    persisted: false,
    result: {
      answers: [],
      attempt_id: id,
      attempt_number: 2,
      attempts_remaining: 4,
      client_result_id: id,
      correct: 0,
      counts_for_leaderboard: false,
      incorrect: 0,
      max_attempts: 6,
      percentage: 0,
      persisted: false,
      rank: null,
      score: 0,
      skipped: 0,
      submitted_at: '2026-01-01T10:00:00Z',
      tab_violations: 0,
      test_id: 7,
      test_title: 'Practice Test',
      topper: null,
      total_marks: 10,
      total_participants: 1,
    },
  }
}

describe('useTestSubmission NAT answers', () => {
  it('commits the active NAT answer before building the submit payload', async () => {
    const answersRef = { current: {} }
    const commitNAT = vi.fn(() => {
      answersRef.current = { ...answersRef.current, 1: '42' }
    })
    const resultData: SubmitResult = {
      id: 9,
      test_id: 7,
      status: 'submitted',
      started_at: null,
      submitted_at: '2026-01-01T10:00:00Z',
      score: 1,
      total_marks: 1,
      tab_violations: 0,
      fullscreen_violations: 0,
      persisted: true,
    }
    vi.mocked(testAPI.submitTest).mockResolvedValueOnce(apiResponse(resultData))

    const { result } = renderHook(() => useTestSubmission({
      isPreview: false,
      navigate: vi.fn(),
      attemptRef: { current: { id: 3 } },
      answersRef,
      questionsRef: {
        current: [{
          id: 1,
          question_type: 'nat',
          question_text: 'NAT',
          question_image_url: null,
          options: [],
          option_images: null,
          order_index: 0,
          marks: 1,
          negative_marks: 0,
          subject: null,
          topic: null,
        } satisfies TestQuestion],
      },
      timingsRef: { current: {} },
      testIdRef: { current: 7 },
      submitLockRef: { current: false },
      commitNAT,
      flushCurrentTiming: vi.fn(),
    }))

    await act(async () => result.current.doSubmit())

    expect(commitNAT).toHaveBeenCalledOnce()
    expect(testAPI.submitTest).toHaveBeenCalledWith(7, 3, [
      { question_id: 1, selected_answer: '42', time_spent_seconds: 0 },
    ])
  })

  it('flushes active question timing before testAPI.submitTest and includes flushed time in payload', async () => {
    const timingsRef = { current: {} }
    const flushCurrentTiming = vi.fn(() => {
      timingsRef.current = { ...timingsRef.current, 1: 12 }
    })
    vi.mocked(testAPI.submitTest).mockResolvedValueOnce(apiResponse(createPersistedResult(9)))

    const options = createOptions({
      answersRef: { current: { 1: 'A' } },
      questionsRef: {
        current: [{
          id: 1,
          question_type: 'mcq',
          question_text: 'MCQ',
          question_image_url: null,
          options: ['A', 'B'],
          option_images: null,
          order_index: 0,
          marks: 1,
          negative_marks: 0,
          subject: null,
          topic: null,
        } satisfies TestQuestion],
      },
      timingsRef,
      flushCurrentTiming,
    })
    const { result } = renderHook(() => useTestSubmission(options))

    await act(async () => result.current.doSubmit())

    expect(flushCurrentTiming).toHaveBeenCalledOnce()
    expect(vi.mocked(flushCurrentTiming).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(testAPI.submitTest).mock.invocationCallOrder[0],
    )
    expect(testAPI.submitTest).toHaveBeenCalledWith(7, 3, [
      { question_id: 1, selected_answer: 'A', time_spent_seconds: 12 },
    ])
  })

  it('silently releases the submission state when no attempt exists', async () => {
    const options = createOptions({ attemptRef: { current: null } })
    const { result } = renderHook(() => useTestSubmission(options))

    await act(async () => result.current.doSubmit())

    expect(testAPI.submitTest).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    expect(result.current.submitLockRef.current).toBe(false)
    expect(result.current.submitting).toBe(false)
  })

  it('submits with the same payload when an attempt exists', async () => {
    vi.mocked(testAPI.submitTest).mockRejectedValueOnce(new Error('request failed'))
    const options = createOptions()
    const { result } = renderHook(() => useTestSubmission(options))

    await act(async () => result.current.doSubmit())

    expect(testAPI.submitTest).toHaveBeenCalledExactlyOnceWith(7, 3, [])
  })

  it.each(missingTestIds)('reports a missing test identifier (%s) and releases the submission state', async testId => {
    const options = createOptions({ testIdRef: { current: testId } })
    const { result } = renderHook(() => useTestSubmission(options))

    await act(async () => result.current.doSubmit())

    expect(testAPI.submitTest).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('Unable to submit test: test identifier is required')
    expect(result.current.submitLockRef.current).toBe(false)
    expect(result.current.submitting).toBe(false)
  })

  it.each(missingTestIds)('submits the same payload when the test identifier (%s) is present', async () => {
    vi.mocked(testAPI.submitTest).mockRejectedValueOnce(new Error('request failed'))
    const options = createOptions({ testIdRef: { current: 7 } })
    const { result } = renderHook(() => useTestSubmission(options))

    await act(async () => result.current.doSubmit())

    expect(testAPI.submitTest).toHaveBeenCalledExactlyOnceWith(7, 3, [])
  })

  it('displays the server error detail when submission fails with a string detail', async () => {
    vi.mocked(testAPI.submitTest).mockRejectedValueOnce({
      response: { data: { detail: 'Submission deadline passed' } },
    })
    const options = createOptions()
    const { result } = renderHook(() => useTestSubmission(options))

    await act(async () => result.current.doSubmit())

    expect(toast.error).toHaveBeenCalledWith('Submission deadline passed')
    expect(result.current.submitting).toBe(false)
    expect(result.current.submitLockRef.current).toBe(false)
  })

  it('displays the fallback error message when submission fails with an array detail', async () => {
    vi.mocked(testAPI.submitTest).mockRejectedValueOnce({
      response: { data: { detail: [{ msg: 'Validation error' }] } },
    })
    const options = createOptions()
    const { result } = renderHook(() => useTestSubmission(options))

    await act(async () => result.current.doSubmit())

    expect(toast.error).toHaveBeenCalledWith('Submit failed. Please try again.')
    expect(result.current.submitting).toBe(false)
    expect(result.current.submitLockRef.current).toBe(false)
  })

  it('navigates to practice results with state and no error toast when sessionStorage.setItem throws', async () => {
    const practiceData = createPracticeResult()
    vi.mocked(testAPI.submitTest).mockResolvedValueOnce(apiResponse(practiceData))
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError')
    })
    const options = createOptions()
    const { result } = renderHook(() => useTestSubmission(options))

    await act(async () => result.current.doSubmit())

    expect(toast.error).not.toHaveBeenCalled()
    expect(toast.success).toHaveBeenCalledWith('Test submitted successfully!')
    expect(options.navigate).toHaveBeenCalledWith('/results/practice-3', {
      state: { result: practiceData.result },
      replace: true,
    })
    expect(setItemSpy).toHaveBeenCalledTimes(2)
  })

  it('removes older practice-result keys and retries sessionStorage.setItem once on failure', async () => {
    sessionStorage.setItem('practice-result:old-1', '{"stale":true}')
    sessionStorage.setItem('unrelated-key', 'keep')
    const practiceData = createPracticeResult()
    vi.mocked(testAPI.submitTest).mockResolvedValueOnce(apiResponse(practiceData))

    const originalSetItem = Storage.prototype.setItem
    let calls = 0
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      calls += 1
      if (calls === 1) {
        throw new DOMException('Quota exceeded', 'QuotaExceededError')
      }
      originalSetItem.call(this, key, value)
    })

    const options = createOptions()
    const { result } = renderHook(() => useTestSubmission(options))

    await act(async () => result.current.doSubmit())

    expect(sessionStorage.getItem('practice-result:old-1')).toBeNull()
    expect(sessionStorage.getItem('unrelated-key')).toBe('keep')
    expect(sessionStorage.getItem('practice-result:practice-3')).toBe(
      JSON.stringify(practiceData.result),
    )
    expect(toast.error).not.toHaveBeenCalled()
    expect(options.navigate).toHaveBeenCalledWith('/results/practice-3', {
      state: { result: practiceData.result },
      replace: true,
    })
  })

  it('does not call exitFullscreenBestEffort when submit fails', async () => {
    vi.mocked(testAPI.submitTest).mockRejectedValueOnce(new Error('network error'))
    const options = createOptions()
    const { result } = renderHook(() => useTestSubmission(options))

    await act(async () => result.current.doSubmit())

    expect(exitFullscreenBestEffort).not.toHaveBeenCalled()
  })

  it('calls exitFullscreenBestEffort only after submitTest succeeds', async () => {
    let resolveSubmit!: (value: ApiResponse<SubmitResult>) => void
    vi.mocked(testAPI.submitTest).mockImplementationOnce(
      () => new Promise(resolve => { resolveSubmit = resolve }),
    )
    const options = createOptions()
    const { result } = renderHook(() => useTestSubmission(options))

    act(() => {
      result.current.doSubmit()
    })

    expect(testAPI.submitTest).toHaveBeenCalledOnce()
    expect(exitFullscreenBestEffort).not.toHaveBeenCalled()

    await act(async () => {
      resolveSubmit(apiResponse({
        id: 9,
        test_id: 7,
        status: 'submitted',
        started_at: null,
        submitted_at: '2026-01-01T10:00:00Z',
        score: 1,
        total_marks: 1,
        tab_violations: 0,
        fullscreen_violations: 0,
        persisted: true,
      }))
    })

    await waitFor(() => expect(options.navigate).toHaveBeenCalledWith('/results/9', { replace: true }))
    expect(exitFullscreenBestEffort).toHaveBeenCalledOnce()
  })

  it('retries auto-submit on 502 and succeeds on the second attempt', async () => {
    vi.useFakeTimers()
    vi.mocked(testAPI.submitTest)
      .mockRejectedValueOnce({ response: { status: 502 } })
      .mockResolvedValueOnce(apiResponse(createPersistedResult(9)))

    const options = createOptions()
    const { result } = renderHook(() => useTestSubmission(options))

    act(() => {
      result.current.doSubmit(true)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })

    expect(testAPI.submitTest).toHaveBeenCalledTimes(2)
    expect(exitFullscreenBestEffort).toHaveBeenCalledOnce()
    expect(toast.error).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('Time up! Auto-submitted.', { duration: 5000 })
    expect(options.navigate).toHaveBeenCalledWith('/results/9', { replace: true })
  })

  it('stops auto-submit after 3 failed 502 attempts, shows error toast, and releases lock', async () => {
    vi.useFakeTimers()
    vi.mocked(testAPI.submitTest)
      .mockRejectedValueOnce({ response: { status: 502 } })
      .mockRejectedValueOnce({ response: { status: 502 } })
      .mockRejectedValueOnce({ response: { status: 502 } })

    const options = createOptions()
    const { result } = renderHook(() => useTestSubmission(options))

    act(() => {
      result.current.doSubmit(true)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })

    expect(testAPI.submitTest).toHaveBeenCalledTimes(3)
    expect(exitFullscreenBestEffort).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('Submit failed. Please try again.')
    expect(options.navigate).not.toHaveBeenCalled()
    expect(result.current.submitLockRef.current).toBe(false)
    expect(result.current.submitting).toBe(false)
  })

  it('does not retry manual submit on 502', async () => {
    vi.useFakeTimers()
    vi.mocked(testAPI.submitTest).mockRejectedValueOnce({ response: { status: 502 } })

    const options = createOptions()
    const { result } = renderHook(() => useTestSubmission(options))

    await act(async () => result.current.doSubmit(false))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })

    expect(testAPI.submitTest).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith('Submit failed. Please try again.')
    expect(result.current.submitLockRef.current).toBe(false)
    expect(result.current.submitting).toBe(false)
  })

  it('treats 400 "Already submitted" after a 504 as success and navigates to results with replace', async () => {
    vi.useFakeTimers()
    vi.mocked(testAPI.submitTest)
      .mockRejectedValueOnce({ response: { status: 504 } })
      .mockRejectedValueOnce({
        response: { status: 400, data: { detail: 'Already submitted' } },
      })

    const options = createOptions({ attemptRef: { current: { id: 42 } } })
    const { result } = renderHook(() => useTestSubmission(options))

    act(() => {
      result.current.doSubmit(true)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })

    expect(testAPI.submitTest).toHaveBeenCalledTimes(2)
    expect(exitFullscreenBestEffort).toHaveBeenCalledOnce()
    expect(toast.error).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledWith('Time up! Auto-submitted.', { duration: 5000 })
    expect(options.navigate).toHaveBeenCalledWith('/results/42', { replace: true })
  })

  it('shows error and does not retry when a practice attempt returns 404 after a 504', async () => {
    vi.useFakeTimers()
    vi.mocked(testAPI.submitTest)
      .mockRejectedValueOnce({ response: { status: 504 } })
      .mockRejectedValueOnce({
        response: { status: 404, data: { detail: 'Attempt not found' } },
      })

    const options = createOptions()
    const { result } = renderHook(() => useTestSubmission(options))

    act(() => {
      result.current.doSubmit(true)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })

    expect(testAPI.submitTest).toHaveBeenCalledTimes(2)
    expect(toast.error).toHaveBeenCalledWith('Attempt not found')
    expect(options.navigate).not.toHaveBeenCalled()
    expect(result.current.submitLockRef.current).toBe(false)
    expect(result.current.submitting).toBe(false)
  })

  it('retries auto-submit on network error and 408 before succeeding', async () => {
    vi.useFakeTimers()
    vi.mocked(testAPI.submitTest)
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce({ response: { status: 408 } })
      .mockResolvedValueOnce(apiResponse(createPersistedResult(9)))

    const options = createOptions()
    const { result } = renderHook(() => useTestSubmission(options))

    act(() => {
      result.current.doSubmit(true)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })

    expect(testAPI.submitTest).toHaveBeenCalledTimes(3)
    expect(options.navigate).toHaveBeenCalledWith('/results/9', { replace: true })
  })

  it('does not retry auto-submit on non-retryable 400 error on the first attempt', async () => {
    vi.useFakeTimers()
    vi.mocked(testAPI.submitTest).mockRejectedValueOnce({
      response: { status: 400, data: { detail: 'Already submitted' } },
    })

    const options = createOptions()
    const { result } = renderHook(() => useTestSubmission(options))

    await act(async () => result.current.doSubmit(true))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })

    expect(testAPI.submitTest).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledWith('Already submitted')
    expect(options.navigate).not.toHaveBeenCalled()
    expect(result.current.submitLockRef.current).toBe(false)
  })

  it('navigates to admin test detail with replace in preview mode', async () => {
    const options = createOptions({ isPreview: true, testIdRef: { current: 15 } })
    const { result } = renderHook(() => useTestSubmission(options))

    await act(async () => result.current.doSubmit())

    expect(testAPI.submitTest).not.toHaveBeenCalled()
    expect(exitFullscreenBestEffort).toHaveBeenCalledOnce()
    expect(toast.success).toHaveBeenCalledWith('Preview submitted successfully! (No data saved)')
    expect(options.navigate).toHaveBeenCalledWith('/admin/tests/15', { replace: true })
  })

  it('closes the confirm modal when auto-submit starts', async () => {
    let resolveSubmit!: (value: ApiResponse<SubmitResult>) => void
    vi.mocked(testAPI.submitTest).mockImplementationOnce(
      () => new Promise(resolve => { resolveSubmit = resolve }),
    )
    const options = createOptions()
    const { result } = renderHook(() => useTestSubmission(options))

    act(() => result.current.setShowConfirm(true))
    expect(result.current.showConfirm).toBe(true)

    act(() => {
      result.current.doSubmit(true)
    })

    expect(result.current.showConfirm).toBe(false)

    await act(async () => {
      resolveSubmit(apiResponse(createPersistedResult(9)))
    })
    await waitFor(() => expect(options.navigate).toHaveBeenCalledWith('/results/9', { replace: true }))
  })

  it('keeps the confirm modal open during manual submit and after failure', async () => {
    let rejectSubmit!: (err: unknown) => void
    vi.mocked(testAPI.submitTest).mockImplementationOnce(
      () => new Promise((_, reject) => { rejectSubmit = reject }),
    )
    const options = createOptions()
    const { result } = renderHook(() => useTestSubmission(options))

    act(() => result.current.setShowConfirm(true))
    act(() => {
      result.current.doSubmit(false)
    })

    expect(result.current.submitting).toBe(true)
    expect(result.current.showConfirm).toBe(true)

    await act(async () => {
      rejectSubmit(new Error('network error'))
    })
    await waitFor(() => expect(result.current.submitting).toBe(false))

    expect(result.current.showConfirm).toBe(true)
  })
})

describe('useTestSubmission + useTestAnswerState integration', () => {
  const twoMcqQuestions: TestQuestion[] = [
    {
      id: 1,
      question_type: 'mcq',
      question_text: 'MCQ 1',
      question_image_url: null,
      options: ['A', 'B'],
      option_images: null,
      order_index: 0,
      marks: 1,
      negative_marks: 0,
      subject: null,
      topic: null,
    },
    {
      id: 2,
      question_type: 'mcq',
      question_text: 'MCQ 2',
      question_image_url: null,
      options: ['A', 'B'],
      option_images: null,
      order_index: 1,
      marks: 2,
      negative_marks: 0.66,
      subject: null,
      topic: null,
    },
  ]

  function useIntegratedSubmissionHarness(testQuestions: TestQuestion[] = twoMcqQuestions) {
    const [current, setCurrent] = useState(0)
    const answersRef = useRef<Record<number, string | undefined>>({})
    const timingsRef = useRef<Record<number, number>>({})
    const attemptRef = useRef({ id: 3 })
    const questionsRef = useRef(testQuestions)
    const testIdRef = useRef<number | string | undefined>(7)
    const submitLockRef = useRef(false)
    const navigate = vi.fn()

    const answerState = useTestAnswerState({
      current,
      questions: testQuestions,
      currentQuestion: testQuestions[current],
      answersRef,
      timingsRef,
    })

    const submission = useTestSubmission({
      isPreview: false,
      navigate,
      attemptRef,
      answersRef,
      questionsRef,
      timingsRef,
      testIdRef,
      submitLockRef,
      commitNAT: answerState.commitNAT,
      flushCurrentTiming: answerState.flushCurrentTiming,
    })

    return { ...answerState, ...submission, current, setCurrent }
  }

  it('includes an immediately clicked MCQ answer when submit runs in the same tick', async () => {
    vi.mocked(testAPI.submitTest).mockResolvedValueOnce(apiResponse(createPersistedResult(9)))
    const { result } = renderHook(() => useIntegratedSubmissionHarness())

    await act(async () => {
      result.current.setMCQ('B')
      result.current.doSubmit()
      await Promise.resolve()
    })

    expect(testAPI.submitTest).toHaveBeenCalledExactlyOnceWith(7, 3, [
      { question_id: 1, selected_answer: 'B', time_spent_seconds: 0 },
      { question_id: 2, selected_answer: null, time_spent_seconds: 0 },
    ])
  })

  it('includes final active question time (7s) and exact payload shape in submitTest', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    vi.mocked(testAPI.submitTest).mockResolvedValueOnce(apiResponse(createPersistedResult(9)))
    const { result } = renderHook(() => useIntegratedSubmissionHarness())

    act(() => {
      result.current.setMCQ('A')
      vi.advanceTimersByTime(2000)
    })
    act(() => result.current.setCurrent(1))
    act(() => {
      result.current.setMCQ('B')
      vi.advanceTimersByTime(7000)
    })

    await act(async () => {
      result.current.doSubmit()
      await Promise.resolve()
    })

    expect(testAPI.submitTest).toHaveBeenCalledExactlyOnceWith(7, 3, [
      { question_id: 1, selected_answer: 'A', time_spent_seconds: 2 },
      { question_id: 2, selected_answer: 'B', time_spent_seconds: 7 },
    ])
  })

  it('includes final active question time (7s) and exact payload shape on timer-expiry auto-submit', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    vi.mocked(testAPI.submitTest).mockResolvedValueOnce(apiResponse(createPersistedResult(9)))
    const { result } = renderHook(() => useIntegratedSubmissionHarness())

    act(() => result.current.setCurrent(1))
    act(() => {
      result.current.setMCQ('A')
      vi.advanceTimersByTime(7000)
    })

    await act(async () => {
      result.current.handleTimerExpire()
      await Promise.resolve()
    })

    expect(testAPI.submitTest).toHaveBeenCalledExactlyOnceWith(7, 3, [
      { question_id: 1, selected_answer: null, time_spent_seconds: 0 },
      { question_id: 2, selected_answer: 'A', time_spent_seconds: 7 },
    ])
  })
})
