import { act, renderHook } from '@testing-library/react'
import { AxiosHeaders } from 'axios'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testAPI } from '../api/api'
import useTestAutosave from './useTestAutosave'
import type { TestAutosaveParams } from './useTestAutosave'

vi.mock('../api/api', () => ({
  testAPI: { saveAnswers: vi.fn() },
}))

const missingTestIds: Array<TestAutosaveParams['testIdRef']['current']> = [undefined, '']
const missingAttemptReferences: Array<TestAutosaveParams['attemptRef']['current']> = [
  null,
  { id: '' },
]

describe('useTestAutosave', () => {
  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('sends an empty answer snapshot and preserves numeric attempt identifier zero', () => {
    vi.useFakeTimers()
    vi.mocked(testAPI.saveAnswers).mockRejectedValue(new Error('network unavailable'))
    const answersRef = { current: {} }
    const timingsRef = { current: {} }
    const attemptRef: TestAutosaveParams['attemptRef'] = { current: { id: 0 } }
    const testIdRef: TestAutosaveParams['testIdRef'] = { current: 7 }

    renderHook(() => useTestAutosave({
      attempt: { id: 3 },
      isPreview: false,
      answersRef,
      timingsRef,
      attemptRef,
      testIdRef,
      submitLockRef: { current: false },
    }))

    act(() => vi.advanceTimersByTime(30000))

    expect(testAPI.saveAnswers).toHaveBeenCalledExactlyOnceWith(7, 0, [])
  })

  it.each(missingTestIds)('silently skips an autosave when the test identifier is %s', testId => {
    vi.useFakeTimers()
    const testIdRef: TestAutosaveParams['testIdRef'] = { current: testId }

    renderHook(() => useTestAutosave({
      attempt: { id: 0 },
      isPreview: false,
      answersRef: { current: {} },
      timingsRef: { current: {} },
      attemptRef: { current: { id: 0 } },
      testIdRef,
      submitLockRef: { current: false },
    }))

    act(() => vi.advanceTimersByTime(30000))

    expect(testAPI.saveAnswers).not.toHaveBeenCalled()
  })

  it.each(missingAttemptReferences)('silently skips an autosave when the attempt reference is %s', attempt => {
    vi.useFakeTimers()
    const attemptRef: TestAutosaveParams['attemptRef'] = { current: attempt }

    renderHook(() => useTestAutosave({
      attempt: { id: 3 },
      isPreview: false,
      answersRef: { current: {} },
      timingsRef: { current: {} },
      attemptRef,
      testIdRef: { current: 7 },
      submitLockRef: { current: false },
    }))

    act(() => vi.advanceTimersByTime(30000))

    expect(testAPI.saveAnswers).not.toHaveBeenCalled()
  })

  it('skips autosave tick while submitLockRef is true and resumes after the lock is released', () => {
    vi.useFakeTimers()
    vi.mocked(testAPI.saveAnswers).mockResolvedValue({
      data: { message: 'Saved' },
      status: 200,
      statusText: 'OK',
      headers: {},
      config: { headers: new AxiosHeaders() },
    })
    const submitLockRef = { current: true }

    renderHook(() => useTestAutosave({
      attempt: { id: 3 },
      isPreview: false,
      answersRef: { current: {} },
      timingsRef: { current: {} },
      attemptRef: { current: { id: 3 } },
      testIdRef: { current: 7 },
      submitLockRef,
    }))

    act(() => vi.advanceTimersByTime(30000))
    expect(testAPI.saveAnswers).not.toHaveBeenCalled()

    submitLockRef.current = false
    act(() => vi.advanceTimersByTime(30000))
    expect(testAPI.saveAnswers).toHaveBeenCalledExactlyOnceWith(7, 3, [])
  })

  describe('unchanged-snapshot skip and overlap guard', () => {
    const savedResponse = () => ({
      data: { message: 'Saved' },
      status: 200,
      statusText: 'OK',
      headers: {},
      config: { headers: new AxiosHeaders() },
    })
    const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(30000) })

    function setup(attempt: { id: number } = { id: 3 }) {
      const answersRef: TestAutosaveParams['answersRef'] = { current: { 1: 'A' } }
      const timingsRef: TestAutosaveParams['timingsRef'] = { current: { 1: 5 } }
      const hook = renderHook(
        (props: { attempt: { id: number } }) => useTestAutosave({
          attempt: props.attempt,
          isPreview: false,
          answersRef,
          timingsRef,
          attemptRef: { current: { id: 3 } },
          testIdRef: { current: 7 },
          submitLockRef: { current: false },
        }),
        { initialProps: { attempt } },
      )
      return { answersRef, timingsRef, ...hook }
    }

    it('does not resend an unchanged snapshot after a successful save', async () => {
      vi.useFakeTimers()
      vi.mocked(testAPI.saveAnswers).mockResolvedValue(savedResponse())
      setup()

      await tick()
      await tick()
      await tick()

      expect(testAPI.saveAnswers).toHaveBeenCalledExactlyOnceWith(
        7, 3, [{ question_id: 1, selected_answer: 'A', time_spent_seconds: 5 }],
      )
    })

    it('sends again when an answer changes', async () => {
      vi.useFakeTimers()
      vi.mocked(testAPI.saveAnswers).mockResolvedValue(savedResponse())
      const { answersRef } = setup()

      await tick()
      answersRef.current = { 1: 'B' }
      await tick()

      expect(testAPI.saveAnswers).toHaveBeenCalledTimes(2)
      expect(testAPI.saveAnswers).toHaveBeenLastCalledWith(
        7, 3, [{ question_id: 1, selected_answer: 'B', time_spent_seconds: 5 }],
      )
    })

    it('sends again when only the time spent changes', async () => {
      vi.useFakeTimers()
      vi.mocked(testAPI.saveAnswers).mockResolvedValue(savedResponse())
      const { timingsRef } = setup()

      await tick()
      timingsRef.current = { 1: 12 }
      await tick()

      expect(testAPI.saveAnswers).toHaveBeenCalledTimes(2)
    })

    it('retries the same snapshot after a failed save', async () => {
      vi.useFakeTimers()
      vi.mocked(testAPI.saveAnswers)
        .mockRejectedValueOnce(new Error('network unavailable'))
        .mockResolvedValue(savedResponse())
      setup()

      await tick()
      await tick()
      await tick()

      expect(testAPI.saveAnswers).toHaveBeenCalledTimes(2)
    })

    it('does not start a second request while one is still in flight', async () => {
      vi.useFakeTimers()
      let resolveSave: (value: ReturnType<typeof savedResponse>) => void = () => {}
      vi.mocked(testAPI.saveAnswers).mockReturnValueOnce(
        new Promise(resolve => { resolveSave = resolve }),
      )
      vi.mocked(testAPI.saveAnswers).mockResolvedValue(savedResponse())
      const { answersRef } = setup()

      await tick()
      answersRef.current = { 1: 'B' }
      await tick()
      expect(testAPI.saveAnswers).toHaveBeenCalledTimes(1)

      await act(async () => { resolveSave(savedResponse()) })
      await tick()
      expect(testAPI.saveAnswers).toHaveBeenCalledTimes(2)
    })

    it('resets the saved snapshot when the attempt changes', async () => {
      vi.useFakeTimers()
      vi.mocked(testAPI.saveAnswers).mockResolvedValue(savedResponse())
      const { rerender } = setup({ id: 3 })

      await tick()
      expect(testAPI.saveAnswers).toHaveBeenCalledTimes(1)

      rerender({ attempt: { id: 4 } })
      await tick()
      expect(testAPI.saveAnswers).toHaveBeenCalledTimes(2)
    })
  })
})
