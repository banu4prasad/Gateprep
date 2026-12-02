import { act, renderHook } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import useTestAnswerState from './useTestAnswerState'
import useTestProgress from './useTestProgress'
import type { TestQuestion } from '@/types/api'

afterEach(() => {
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
})
