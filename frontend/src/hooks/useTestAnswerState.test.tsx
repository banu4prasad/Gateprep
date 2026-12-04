import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode, useLayoutEffect, useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import NatInput from '../components/test/NatInput'
import useTestAnswerState from './useTestAnswerState'
import useTestProgress from './useTestProgress'
import type { TestQuestion } from '@/types/api'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function makeQuestion(
  id: number,
  question_type: TestQuestion['question_type'],
  options: string[] = [],
): TestQuestion {
  return {
    id,
    question_type,
    question_text: `${question_type.toUpperCase()} ${id}`,
    question_image_url: null,
    options,
    option_images: null,
    order_index: id - 1,
    marks: 1,
    negative_marks: 0,
    subject: null,
    topic: null,
  }
}

const questions: TestQuestion[] = [
  {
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
  },
  {
    id: 2,
    question_type: 'mcq',
    question_text: 'MCQ',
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

function useTestNavigationState(testQuestions: TestQuestion[] = questions) {
  const [current, setCurrent] = useState(0)
  const [qs, setQs] = useState(testQuestions)
  const answersRef = useRef<Record<number, string | undefined>>({})
  const timingsRef = useRef<Record<number, number>>({})
  const answerState = useTestAnswerState({
    current,
    questions: qs,
    currentQuestion: qs[current],
    answersRef,
    timingsRef,
  })
  const progress = useTestProgress({
    questions: qs,
    answers: answerState.answers,
    current,
    currentQuestion: qs[current],
    setCurrent,
    commitNAT: answerState.commitNAT,
    setMarked: answerState.setMarked,
    visited: answerState.visited,
  })

  return { ...answerState, ...progress, answersRef, timingsRef, current, setCurrent, setQuestions: setQs }
}

describe('useTestAnswerState NAT answers', () => {
  it('keeps the active value in answersRef as the user types', () => {
    const { result } = renderHook(() => useTestNavigationState())

    act(() => result.current.updateNatInput('42.5'))

    expect(result.current.answersRef.current[1]).toBe('42.5')
    expect(result.current.answers[1]).toBe('42.5')
  })

  it('keeps a typed NAT answer when Mark & Next advances the question', () => {
    const { result } = renderHook(() => useTestNavigationState())

    act(() => result.current.updateNatInput('42'))
    act(() => result.current.markAndNext())

    expect(result.current.current).toBe(1)
    expect(result.current.answersRef.current[1]).toBe('42')
    expect(result.current.answers[1]).toBe('42')
  })

  it('counts only visited-but-unanswered questions in notAnswered', () => {
    const { result } = renderHook(() => useTestNavigationState())

    expect(result.current.answered).toBe(0)
    expect(result.current.notAnswered).toBe(1)
    expect(result.current.notVisited).toBe(1)

    act(() => result.current.setCurrent(1))
    expect(result.current.answered).toBe(0)
    expect(result.current.notAnswered).toBe(2)
    expect(result.current.notVisited).toBe(0)

    act(() => result.current.setMCQ('A'))
    expect(result.current.answered).toBe(1)
    expect(result.current.notAnswered).toBe(1)
    expect(result.current.notVisited).toBe(0)
  })

  it('excludes hydrated/pre-filled answers from notVisited even if visited lacks their id', () => {
    const { result } = renderHook(() => useTestNavigationState())

    act(() => result.current.setAnswers({ 2: 'B' }))

    expect(result.current.answered).toBe(1)
    expect(result.current.notAnswered).toBe(1)
    expect(result.current.notVisited).toBe(0)
  })

  it('leaves an MCQ answer intact when commitNAT runs with an empty natInput', () => {
    const { result } = renderHook(() => useTestNavigationState())

    act(() => result.current.setCurrent(1))
    act(() => result.current.setMCQ('A'))
    act(() => result.current.commitNAT())

    expect(result.current.answers[2]).toBe('A')
    expect(result.current.answersRef.current[2]).toBe('A')
  })

  it('leaves an MCQ answer intact when commitNAT runs with a stale NAT value from a previous question', () => {
    const { result } = renderHook(() => useTestNavigationState())

    act(() => result.current.updateNatInput('42'))
    act(() => result.current.saveAndNext())
    act(() => result.current.setMCQ('B'))
    act(() => result.current.commitNAT())

    expect(result.current.answers[1]).toBe('42')
    expect(result.current.answers[2]).toBe('B')
    expect(result.current.answersRef.current[2]).toBe('B')
  })
})

describe('useTestAnswerState flushCurrentTiming', () => {
  it('flushes active question timing without double counting on subsequent flushes or navigation', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const { result } = renderHook(() => useTestNavigationState())

    act(() => vi.advanceTimersByTime(5000))
    act(() => result.current.flushCurrentTiming())

    expect(result.current.timingsRef.current[1]).toBe(5)
    expect(result.current.timings[1]).toBe(5)

    act(() => result.current.flushCurrentTiming())
    expect(result.current.timingsRef.current[1]).toBe(5)

    act(() => vi.advanceTimersByTime(3000))
    act(() => result.current.setCurrent(1))

    expect(result.current.timingsRef.current[1]).toBe(8)
    expect(result.current.timings[1]).toBe(8)
  })

  it('preserves sub-second remainder across flushes', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const { result } = renderHook(() => useTestNavigationState())

    act(() => vi.advanceTimersByTime(5600))
    act(() => result.current.flushCurrentTiming())
    expect(result.current.timingsRef.current[1]).toBe(5)

    act(() => vi.advanceTimersByTime(400))
    act(() => result.current.flushCurrentTiming())
    expect(result.current.timingsRef.current[1]).toBe(6)
  })

  it('accumulates timing onto pre-existing ref timings on question change', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const { result } = renderHook(() => useTestNavigationState())

    act(() => {
      result.current.timingsRef.current = { 1: 48 }
      result.current.setTimings({ 1: 48 })
    })
    act(() => vi.advanceTimersByTime(4000))
    act(() => result.current.setCurrent(1))

    expect(result.current.timingsRef.current[1]).toBe(52)
    expect(result.current.timings[1]).toBe(52)
  })
})

describe('useTestAnswerState NAT sync and ref-first updates', () => {
  it('keeps trailing space in natInput while saving the trimmed value', () => {
    const { result } = renderHook(() => useTestNavigationState())

    act(() => result.current.updateNatInput('12 '))

    expect(result.current.natInput).toBe('12 ')
    expect(result.current.answers[1]).toBe('12')
    expect(result.current.answersRef.current[1]).toBe('12')
  })

  it('still trims when commitNAT commits a padded NAT value', () => {
    const { result } = renderHook(() => useTestNavigationState())

    act(() => result.current.setNatInput('  12.5  '))
    act(() => result.current.commitNAT())

    expect(result.current.answers[1]).toBe('12.5')
    expect(result.current.answersRef.current[1]).toBe('12.5')
  })

  it('shows each NAT question saved answer when switching between NAT questions, including unanswered ones', () => {
    const natQuestions = [makeQuestion(1, 'nat'), makeQuestion(3, 'nat')]
    const { result } = renderHook(() => useTestNavigationState(natQuestions))

    act(() => result.current.updateNatInput('12 '))
    expect(result.current.natInput).toBe('12 ')

    act(() => result.current.setCurrent(1))
    expect(result.current.natInput).toBe('')

    act(() => result.current.updateNatInput('99'))
    expect(result.current.natInput).toBe('99')

    act(() => result.current.setCurrent(0))
    expect(result.current.natInput).toBe('12')

    act(() => result.current.setCurrent(1))
    expect(result.current.natInput).toBe('99')
  })

  it('syncs natInput when switching between NAT questions with identical saved values', () => {
    const natQuestions = [makeQuestion(1, 'nat'), makeQuestion(3, 'nat')]
    const { result } = renderHook(() => useTestNavigationState(natQuestions))

    act(() => {
      result.current.answersRef.current = { 1: '42', 3: '42' }
      result.current.setAnswers({ 1: '42', 3: '42' })
    })
    act(() => result.current.updateNatInput('42 '))
    expect(result.current.natInput).toBe('42 ')

    act(() => result.current.setCurrent(1))
    expect(result.current.natInput).toBe('42')
  })

  it('populates natInput on resume hydration both on mount/start and when answers arrive on the active NAT question', () => {
    const { result: resumeStart } = renderHook(() => useTestNavigationState([]))
    const restoredQuestion = makeQuestion(5, 'nat')

    act(() => {
      resumeStart.current.answersRef.current = { 5: '123.5' }
      resumeStart.current.setAnswers({ 5: '123.5' })
      resumeStart.current.setQuestions([restoredQuestion])
      resumeStart.current.setCurrent(0)
      resumeStart.current.setNatInput('')
    })

    expect(resumeStart.current.natInput).toBe('123.5')

    const { result: lateHydrate } = renderHook(() => useTestNavigationState([restoredQuestion]))
    act(() => lateHydrate.current.setAnswers({ 5: '77.25' }))
    expect(lateHydrate.current.natInput).toBe('77.25')
  })

  it('updates answersRef and state consistently in setMCQ, toggleMSQ, and clearResponse', () => {
    const allTypes = [
      makeQuestion(1, 'nat'),
      makeQuestion(2, 'mcq', ['A', 'B']),
      makeQuestion(3, 'msq', ['A', 'B', 'C']),
    ]
    const { result } = renderHook(() => useTestNavigationState(allTypes))

    act(() => result.current.updateNatInput('42'))
    act(() => result.current.clearResponse())
    expect('1' in result.current.answers).toBe(false)
    expect('1' in result.current.answersRef.current).toBe(false)
    expect(result.current.natInput).toBe('')

    act(() => result.current.setCurrent(1))
    act(() => result.current.setMCQ('A'))
    expect(result.current.answers[2]).toBe('A')
    expect(result.current.answersRef.current[2]).toBe('A')
    act(() => result.current.setMCQ('A'))
    expect(result.current.answers[2]).toBeUndefined()
    expect(result.current.answersRef.current[2]).toBeUndefined()

    act(() => result.current.setCurrent(2))
    act(() => result.current.toggleMSQ('C'))
    act(() => result.current.toggleMSQ('A'))
    expect(result.current.answers[3]).toBe('A,C')
    expect(result.current.answersRef.current[3]).toBe('A,C')
    act(() => result.current.clearResponse())
    expect('3' in result.current.answers).toBe(false)
    expect('3' in result.current.answersRef.current).toBe(false)
  })

  it('removes deselected letters without duplicating them and sets MSQ answer to undefined when empty', () => {
    const msqOnly = [makeQuestion(3, 'msq', ['A', 'B', 'C'])]
    const { result } = renderHook(() => useTestNavigationState(msqOnly))

    act(() => {
      result.current.toggleMSQ('C')
      result.current.toggleMSQ('A')
      result.current.toggleMSQ('B')
    })
    expect(result.current.answers[3]).toBe('A,B,C')
    expect(result.current.answersRef.current[3]).toBe('A,B,C')

    act(() => result.current.toggleMSQ('B'))
    expect(result.current.answers[3]).toBe('A,C')
    expect(result.current.answersRef.current[3]).toBe('A,C')

    act(() => {
      result.current.toggleMSQ('A')
      result.current.toggleMSQ('C')
    })
    expect(result.current.answers[3]).toBeUndefined()
    expect(result.current.answersRef.current[3]).toBeUndefined()
  })

  it('keeps raw NAT text in the DOM input while storing trimmed values when typing with userEvent', async () => {
    const natQuestion = makeQuestion(1, 'nat')
    let latestAnswers: Record<number, string | undefined> = {}
    const answersRef = { current: {} as Record<number, string | undefined> }

    function NatHarness() {
      const timingsRef = useRef<Record<number, number>>({})
      const state = useTestAnswerState({
        current: 0,
        questions: [natQuestion],
        currentQuestion: natQuestion,
        answersRef,
        timingsRef,
      })
      latestAnswers = state.answers

      return (
        <NatInput
          value={state.natInput}
          onChange={state.updateNatInput}
          onCommit={state.commitNAT}
          savedValue={state.answers[natQuestion.id]}
        />
      )
    }

    const user = userEvent.setup()
    render(<NatHarness />)
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Numerical Answer' })

    await user.type(input, '1.5')
    expect(input.value).toBe('1.5')
    expect(input.selectionStart).toBe(3)
    expect(latestAnswers[1]).toBe('1.5')
    expect(answersRef.current[1]).toBe('1.5')

    await user.clear(input)
    await user.type(input, '-')
    expect(input.value).toBe('-')
    expect(input.selectionStart).toBe(1)
    expect(latestAnswers[1]).toBe('-')
    expect(answersRef.current[1]).toBe('-')

    await user.clear(input)
    await user.type(input, '1.')
    expect(input.value).toBe('1.')
    expect(input.selectionStart).toBe(2)
    expect(latestAnswers[1]).toBe('1.')
    expect(answersRef.current[1]).toBe('1.')

    await user.clear(input)
    await user.type(input, ' 2 ')
    expect(input.value).toBe(' 2 ')
    expect(input.selectionStart).toBe(3)
    expect(latestAnswers[1]).toBe('2')
    expect(answersRef.current[1]).toBe('2')
  })

  it('does not double count timings or apply toggles twice under React StrictMode', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const strictQuestions = [
      makeQuestion(1, 'nat'),
      makeQuestion(2, 'mcq', ['A', 'B']),
      makeQuestion(3, 'msq', ['A', 'B']),
    ]
    const externalAnswersRef = { current: {} as Record<number, string | undefined> }
    const externalTimingsRef = { current: {} as Record<number, number> }

    const { result, unmount } = renderHook(
      () => {
        const [current, setCurrent] = useState(0)
        const state = useTestAnswerState({
          current,
          questions: strictQuestions,
          currentQuestion: strictQuestions[current],
          answersRef: externalAnswersRef,
          timingsRef: externalTimingsRef,
        })
        return { ...state, current, setCurrent }
      },
      { wrapper: StrictMode },
    )

    act(() => vi.advanceTimersByTime(7000))
    act(() => result.current.flushCurrentTiming())
    expect(result.current.timings[1]).toBe(7)
    expect(externalTimingsRef.current[1]).toBe(7)

    act(() => result.current.setCurrent(1))
    act(() => result.current.setMCQ('A'))
    expect(result.current.answers[2]).toBe('A')
    expect(externalAnswersRef.current[2]).toBe('A')

    act(() => vi.advanceTimersByTime(5000))
    act(() => result.current.setCurrent(2))
    expect(result.current.timings[2]).toBe(5)
    expect(externalTimingsRef.current[2]).toBe(5)

    act(() => result.current.toggleMSQ('B'))
    expect(result.current.answers[3]).toBe('B')
    expect(externalAnswersRef.current[3]).toBe('B')

    act(() => vi.advanceTimersByTime(4000))
    unmount()
    expect(externalTimingsRef.current).toEqual({ 1: 7, 2: 5, 3: 4 })
  })

  it('flushes elapsed time to the active question when invoked via a stale flushCurrentTiming reference', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const answersRef = { current: {} as Record<number, string | undefined> }
    const timingsRef = { current: {} as Record<number, number> }

    const { result, rerender } = renderHook(
      ({ current }: { current: number }) =>
        useTestAnswerState({
          current,
          questions,
          currentQuestion: questions[current],
          answersRef,
          timingsRef,
        }),
      { initialProps: { current: 0 } },
    )

    const capturedFlush = result.current.flushCurrentTiming

    rerender({ current: 1 })
    expect(result.current.flushCurrentTiming).toBe(capturedFlush)
    act(() => vi.advanceTimersByTime(5000))
    act(() => capturedFlush())

    expect(result.current.timings[2]).toBe(5)
    expect(timingsRef.current[2]).toBe(5)
    expect(result.current.timings[1]).toBeUndefined()
    expect(timingsRef.current[1]).toBeUndefined()
  })

  it('credits time to the prior question without double counting if flushCurrentTiming runs after state change before passive effects flush', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const answersRef = { current: {} as Record<number, string | undefined> }
    const timingsRef = { current: {} as Record<number, number> }
    const flushedGapRef = { current: false }
    let timingsSnapshotDuringGap: Record<number, number> | null = null

    const { result, rerender } = renderHook(
      ({ current }: { current: number }) => {
        const state = useTestAnswerState({
          current,
          questions,
          currentQuestion: questions[current],
          answersRef,
          timingsRef,
        })

        useLayoutEffect(() => {
          if (current === 1 && !flushedGapRef.current) {
            flushedGapRef.current = true
            state.flushCurrentTiming()
            timingsSnapshotDuringGap = { ...timingsRef.current }
          }
        }, [current, state])

        return state
      },
      { initialProps: { current: 0 } },
    )

    act(() => vi.advanceTimersByTime(5000))
    rerender({ current: 1 })

    expect(timingsSnapshotDuringGap).toEqual({ 1: 5 })
    expect(result.current.timings).toEqual({ 1: 5 })
    expect(timingsRef.current).toEqual({ 1: 5 })

    act(() => vi.advanceTimersByTime(3000))
    act(() => result.current.flushCurrentTiming())
    expect(result.current.timings).toEqual({ 1: 5, 2: 3 })
    expect(timingsRef.current).toEqual({ 1: 5, 2: 3 })
  })
})
