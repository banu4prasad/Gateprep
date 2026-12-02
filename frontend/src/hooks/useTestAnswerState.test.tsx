import { act, renderHook } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import useTestAnswerState from './useTestAnswerState'
import useTestProgress from './useTestProgress'
import type { TestQuestion } from '@/types/api'

afterEach(() => {
  vi.useRealTimers()
})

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

function useTestNavigationState() {
  const [current, setCurrent] = useState(0)
  const answersRef = useRef<Record<number, string | undefined>>({})
  const timingsRef = useRef<Record<number, number>>({})
  const answerState = useTestAnswerState({
    current,
    questions,
    currentQuestion: questions[current],
    answersRef,
    timingsRef,
  })
  const progress = useTestProgress({
    questions,
    answers: answerState.answers,
    current,
    currentQuestion: questions[current],
    setCurrent,
    commitNAT: answerState.commitNAT,
    setMarked: answerState.setMarked,
    visited: answerState.visited,
  })

  return { ...answerState, ...progress, answersRef, timingsRef, current, setCurrent }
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
})
