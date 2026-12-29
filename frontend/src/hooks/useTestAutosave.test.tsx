import { act, cleanup, renderHook } from '@testing-library/react'
import { useRef, useState } from 'react'
import { AxiosHeaders } from 'axios'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testAPI } from '../api/api'
import useTestAnswerState from './useTestAnswerState'
import useTestAutosave from './useTestAutosave'
import type { TestAutosaveParams } from './useTestAutosave'
import type { TestQuestion } from '@/types/api'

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
    cleanup()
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

  it('pins autosave payload shape and confirms autosave does not flush active question timing', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    vi.mocked(testAPI.saveAnswers).mockResolvedValue({
      data: { message: 'Saved' },
      status: 200,
      statusText: 'OK',
      headers: {},
      config: { headers: new AxiosHeaders() },
    })

    const testQuestions: TestQuestion[] = [
      {
        id: 1,
        question_type: 'mcq',
        question_text: 'Q1',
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
        question_text: 'Q2',
        question_image_url: null,
        options: ['A', 'B'],
        option_images: null,
        order_index: 1,
        marks: 1,
        negative_marks: 0,
        subject: null,
        topic: null,
      },
    ]
    const attempt = { id: 3 }

    const { result } = renderHook(() => {
      const [current, setCurrent] = useState(0)
      const answersRef = useRef<Record<number, string | undefined>>({})
      const timingsRef = useRef<Record<number, number>>({})
      const attemptRef = useRef(attempt)
      const testIdRef = useRef<number | string | undefined>(7)
      const submitLockRef = useRef(false)
      const answerState = useTestAnswerState({
        current,
        questions: testQuestions,
        currentQuestion: testQuestions[current],
        answersRef,
        timingsRef,
      })

      useTestAutosave({
        attempt,
        isPreview: false,
        answersRef,
        timingsRef,
        attemptRef,
        testIdRef,
        submitLockRef,
      })

      return { ...answerState, setCurrent }
    })

    act(() => result.current.setMCQ('A'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000)
    })

    // Intentional: autosave deliberately reports only timings flushed on question switch or submit so 30s ticks do not mutate timingsRef, bust the snapshot diff, and trigger a full backend save with a row lock each tick.
    expect(testAPI.saveAnswers).toHaveBeenCalledExactlyOnceWith(7, 3, [
      { question_id: 1, selected_answer: 'A', time_spent_seconds: 0 },
    ])

    act(() => result.current.setCurrent(1))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000)
    })

    expect(testAPI.saveAnswers).toHaveBeenCalledTimes(2)
    expect(testAPI.saveAnswers).toHaveBeenLastCalledWith(7, 3, [
      { question_id: 1, selected_answer: 'A', time_spent_seconds: 30 },
    ])
  })

  describe('status reporting, offline recovery, practice mode, and lifecycle saves', () => {
    const savedResponse = (message = 'Saved') => ({
      data: { message },
      status: 200,
      statusText: 'OK',
      headers: {},
      config: { headers: new AxiosHeaders() },
    })

    it('reports saving -> error -> saved recovery transitions', async () => {
      vi.useFakeTimers()
      let rejectFirst: (err: Error) => void = () => {}
      vi.mocked(testAPI.saveAnswers)
        .mockReturnValueOnce(new Promise((_, reject) => { rejectFirst = reject }))
        .mockResolvedValueOnce(savedResponse())

      const { result } = renderHook(() => useTestAutosave({
        attempt: { id: 3 },
        attemptNumber: 1,
        isPreview: false,
        answersRef: { current: { 1: 'A' } },
        timingsRef: { current: { 1: 5 } },
        attemptRef: { current: { id: 3 } },
        testIdRef: { current: 7 },
        submitLockRef: { current: false },
      }))

      expect(result.current.saveStatus).toBe('idle')
      expect(result.current.isBrowserOnly).toBe(false)

      act(() => { vi.advanceTimersByTime(30000) })
      expect(result.current.saveStatus).toBe('saving')

      await act(async () => { rejectFirst(new Error('500')) })
      expect(result.current.saveStatus).toBe('error')
      expect(result.current.lastSavedAt).toBeNull()

      await act(async () => { await vi.advanceTimersByTimeAsync(30000) })
      expect(result.current.saveStatus).toBe('saved')
      expect(result.current.lastSavedAt).toBeInstanceOf(Date)
    })

    it('reports offline state and retries when browser comes back online', async () => {
      vi.useFakeTimers()
      const onlineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
      vi.mocked(testAPI.saveAnswers)
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(savedResponse())

      const { result } = renderHook(() => useTestAutosave({
        attempt: { id: 3 },
        attemptNumber: 1,
        isPreview: false,
        answersRef: { current: { 1: 'A' } },
        timingsRef: { current: {} },
        attemptRef: { current: { id: 3 } },
        testIdRef: { current: 7 },
        submitLockRef: { current: false },
      }))

      await act(async () => { await vi.advanceTimersByTimeAsync(30000) })
      expect(result.current.saveStatus).toBe('offline')

      onlineSpy.mockReturnValue(true)
      await act(async () => { window.dispatchEvent(new Event('online')) })
      expect(testAPI.saveAnswers).toHaveBeenCalledTimes(2)
      expect(result.current.saveStatus).toBe('saved')
      onlineSpy.mockRestore()
    })

    it('restores saved or idle status on reconnect when snapshot is unchanged', async () => {
      vi.useFakeTimers()
      vi.mocked(testAPI.saveAnswers).mockResolvedValueOnce(savedResponse())

      const { result } = renderHook(() => useTestAutosave({
        attempt: { id: 3 },
        attemptNumber: 1,
        isPreview: false,
        answersRef: { current: { 1: 'A' } },
        timingsRef: { current: {} },
        attemptRef: { current: { id: 3 } },
        testIdRef: { current: 7 },
        submitLockRef: { current: false },
      }))

      await act(async () => { await vi.advanceTimersByTimeAsync(30000) })
      expect(result.current.saveStatus).toBe('saved')
      expect(testAPI.saveAnswers).toHaveBeenCalledTimes(1)

      act(() => { window.dispatchEvent(new Event('offline')) })
      expect(result.current.saveStatus).toBe('offline')

      act(() => { window.dispatchEvent(new Event('online')) })
      expect(result.current.saveStatus).toBe('saved')
      expect(testAPI.saveAnswers).toHaveBeenCalledTimes(1)

      // When no snapshot has been saved yet and no valid target exists, reconnect returns to idle.
      const { result: idleResult } = renderHook(() => useTestAutosave({
        attempt: { id: 4 },
        attemptNumber: 1,
        isPreview: false,
        answersRef: { current: {} },
        timingsRef: { current: {} },
        attemptRef: { current: null },
        testIdRef: { current: undefined },
        submitLockRef: { current: false },
      }))
      act(() => { window.dispatchEvent(new Event('offline')) })
      expect(idleResult.current.saveStatus).toBe('offline')
      act(() => { window.dispatchEvent(new Event('online')) })
      expect(idleResult.current.saveStatus).toBe('idle')
    })

    it('marks practice mode as browser-only without network saves', () => {
      vi.useFakeTimers()
      const initialProps: { isPreview: boolean; attemptNumber?: number | string } = {
        isPreview: false,
        attemptNumber: 2,
      }
      const { result, rerender } = renderHook(
        ({ isPreview, attemptNumber }: { isPreview: boolean; attemptNumber?: number | string }) =>
          useTestAutosave({
            attempt: { id: 3 },
            attemptNumber,
            isPreview,
            answersRef: { current: { 1: 'A' } },
            timingsRef: { current: {} },
            attemptRef: { current: { id: 3 } },
            testIdRef: { current: 7 },
            submitLockRef: { current: false },
          }),
        { initialProps },
      )

      expect(result.current.isBrowserOnly).toBe(true)
      expect(result.current.saveStatus).toBe('practice')
      act(() => { vi.advanceTimersByTime(30000) })
      expect(testAPI.saveAnswers).not.toHaveBeenCalled()

      rerender({ isPreview: false, attemptNumber: '2' })
      expect(result.current.isBrowserOnly).toBe(true)
      expect(result.current.saveStatus).toBe('practice')

      rerender({ isPreview: true, attemptNumber: 1 })
      expect(result.current.isBrowserOnly).toBe(true)
      expect(result.current.saveStatus).toBe('practice')
    })

    it('switches to practice browser-only mode when server replies with browser-only message', async () => {
      vi.useFakeTimers()
      vi.mocked(testAPI.saveAnswers).mockResolvedValue(
        savedResponse('Practice answers are kept in browser until submit'),
      )
      const answersRef: TestAutosaveParams['answersRef'] = { current: { 1: 'A' } }
      const { result } = renderHook(() => useTestAutosave({
        attempt: { id: 3 },
        isPreview: false,
        answersRef,
        timingsRef: { current: {} },
        attemptRef: { current: { id: 3 } },
        testIdRef: { current: 7 },
        submitLockRef: { current: false },
      }))

      await act(async () => { await vi.advanceTimersByTimeAsync(30000) })
      expect(result.current.isBrowserOnly).toBe(true)
      expect(result.current.saveStatus).toBe('practice')

      answersRef.current = { 1: 'B' }
      await act(async () => { await vi.advanceTimersByTimeAsync(30000) })
      expect(testAPI.saveAnswers).toHaveBeenCalledTimes(1)
    })

    it('triggers keepalive fetch on visibilitychange hidden and respects submitLockRef', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ message: 'Saved' }),
      })
      vi.stubGlobal('fetch', fetchMock)
      const visSpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      const submitLockRef = { current: false }

      renderHook(() => useTestAutosave({
        attempt: { id: 3 },
        attemptNumber: 1,
        isPreview: false,
        answersRef: { current: { 1: 'A' } },
        timingsRef: { current: { 1: 4 } },
        attemptRef: { current: { id: 3 } },
        testIdRef: { current: 7 },
        submitLockRef,
      }))

      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(fetchMock).toHaveBeenCalledOnce()
      const [url, init] = fetchMock.mock.calls[0]
      expect(String(url)).toContain('/tests/7/attempt/3/save')
      expect(init.keepalive).toBe(true)
      expect(init.credentials).toBe('include')
      expect(init.headers['X-Requested-With']).toBe('XMLHttpRequest')

      submitLockRef.current = true
      await act(async () => {
        window.dispatchEvent(new Event('beforeunload'))
      })
      expect(fetchMock).toHaveBeenCalledOnce()

      visSpy.mockRestore()
      vi.unstubAllGlobals()
    })
  })
})
