import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { TestQuestion } from '@/types/api'

export interface TestAnswerStateParams {
  current: number
  questions: TestQuestion[]
  currentQuestion: TestQuestion | undefined
  answersRef: RefObject<Record<number, string | undefined>>
  timingsRef: RefObject<Record<number, number>>
}
export interface TestAnswerStateResult {
  answers: Record<number, string | undefined>
  setAnswers: Dispatch<SetStateAction<Record<number, string | undefined>>>
  timings: Record<number, number>
  setTimings: Dispatch<SetStateAction<Record<number, number>>>
  marked: Set<number>
  setMarked: Dispatch<SetStateAction<Set<number>>>
  visited: Set<number>
  setVisited: Dispatch<SetStateAction<Set<number>>>
  natInput: string
  setNatInput: (value: string) => void
  updateNatInput: (value: string) => void
  setMCQ: (letter: string) => void
  toggleMSQ: (letter: string) => void
  commitNAT: () => void
  clearResponse: () => void
  flushCurrentTiming: () => void
  questionStartRef: RefObject<number>
}
export default function useTestAnswerState({
  current,
  questions,
  currentQuestion,
  answersRef,
  timingsRef,
}: TestAnswerStateParams): TestAnswerStateResult {
  const [answers, setAnswers] = useState<Record<number, string | undefined>>({})
  const [timings, setTimings] = useState<Record<number, number>>({})
  const [marked, setMarked] = useState<Set<number>>(new Set())
  const [visited, setVisited] = useState<Set<number>>(new Set())
  const [natInput, setNatInputState] = useState('')
  const natInputRef = useRef('')
  const setNatInput = useCallback((value: string) => {
    natInputRef.current = value
    setNatInputState(value)
  }, [])

  const updateNatInput = useCallback((value: string) => {
    setNatInput(value)

    const question = questions[current]
    if (!question || question.question_type !== 'nat') return

    const updated = { ...answersRef.current }
    if (value.trim()) updated[question.id] = value.trim()
    else delete updated[question.id]
    answersRef.current = updated
    setAnswers(updated)
  }, [answersRef, current, questions, setNatInput])

  const questionStartRef = useRef(Date.now())
  const activeQuestionIdRef = useRef<number | null>(null)

  const recordElapsedTiming = useCallback((questionId: number, elapsed: number) => {
    const updated = {
      ...timingsRef.current,
      [questionId]: (timingsRef.current[questionId] || 0) + elapsed,
    }
    timingsRef.current = updated
    setTimings(updated)
  }, [timingsRef])

  const flushCurrentTiming = useCallback(() => {
    const questionId = activeQuestionIdRef.current
    if (questionId === null) return
    const elapsed = Math.floor((Date.now() - questionStartRef.current) / 1000)
    if (elapsed > 0) {
      questionStartRef.current += elapsed * 1000
      recordElapsedTiming(questionId, elapsed)
    }
  }, [recordElapsedTiming])

  // Per-question elapsed timing effect
  useEffect(() => {
    const q = questions[current]
    if (!q) {
      activeQuestionIdRef.current = null
      return
    }
    activeQuestionIdRef.current = q.id
    questionStartRef.current = Date.now()
    return () => {
      const elapsed = Math.floor((Date.now() - questionStartRef.current) / 1000)
      if (elapsed > 0) {
        questionStartRef.current += elapsed * 1000
        recordElapsedTiming(q.id, elapsed)
      }
      activeQuestionIdRef.current = null
    }
  }, [current, questions, recordElapsedTiming])

  // Visited tracking effect (before paint so palette counts stay in sync)
  useLayoutEffect(() => {
    const q = questions[current]
    if (q) setVisited(v => (v.has(q.id) ? v : new Set([...v, q.id])))
  }, [current, questions])

  const currentQuestionId = currentQuestion?.id
  const currentQuestionType = currentQuestion?.question_type

  // NAT input sync on question switch
  useEffect(() => {
    if (currentQuestionType === 'nat' && currentQuestionId !== undefined) {
      setNatInput(answersRef.current[currentQuestionId] || '')
    }
  }, [currentQuestionId, currentQuestionType, answersRef, setNatInput])

  // NAT input sync when the current NAT saved answer changes externally
  const savedAnswer =
    currentQuestionType === 'nat' && currentQuestionId !== undefined
      ? (answers[currentQuestionId] || '')
      : undefined
  useEffect(() => {
    if (savedAnswer !== undefined && natInputRef.current.trim() !== savedAnswer) {
      setNatInput(savedAnswer)
    }
  }, [savedAnswer, setNatInput])

  const setMCQ = useCallback((letter: string) => {
    if (!currentQuestion) return
    const updated = {
      ...answersRef.current,
      [currentQuestion.id]: answersRef.current[currentQuestion.id] === letter ? undefined : letter,
    }
    answersRef.current = updated
    setAnswers(updated)
  }, [currentQuestion, answersRef])

  const toggleMSQ = useCallback((letter: string) => {
    if (!currentQuestion) return
    const cur = (answersRef.current[currentQuestion.id] || '').split(',').filter(Boolean)
    const next = cur.includes(letter) ? cur.filter(l => l !== letter) : [...cur, letter].sort()
    const updated = {
      ...answersRef.current,
      [currentQuestion.id]: next.join(',') || undefined,
    }
    answersRef.current = updated
    setAnswers(updated)
  }, [currentQuestion, answersRef])

  const commitNAT = useCallback(() => {
    if (!currentQuestion || currentQuestion.question_type !== 'nat') return
    const value = natInputRef.current.trim()
    const updated = { ...answersRef.current }
    if (value) updated[currentQuestion.id] = value
    else delete updated[currentQuestion.id]
    answersRef.current = updated
    setAnswers(updated)
  }, [currentQuestion, answersRef])

  const clearResponse = useCallback(() => {
    if (!currentQuestion) return
    const updated = { ...answersRef.current }
    delete updated[currentQuestion.id]
    answersRef.current = updated
    setAnswers(updated)
    setNatInput('')
  }, [currentQuestion, answersRef, setNatInput])

  return {
    answers,
    setAnswers,
    timings,
    setTimings,
    marked,
    setMarked,
    visited,
    setVisited,
    natInput,
    setNatInput,
    updateNatInput,
    setMCQ,
    toggleMSQ,
    commitNAT,
    clearResponse,
    flushCurrentTiming,
    questionStartRef,
  }
}
