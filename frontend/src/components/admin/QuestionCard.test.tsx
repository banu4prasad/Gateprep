import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import QuestionCard from './QuestionCard'
import type { AdminQuestion } from './questionUtils'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('QuestionCard DOM nesting with MathText blocks', () => {
  it('avoids nesting block elements (<pre>, <table>, <div>) inside <p> tags', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const question: AdminQuestion = {
      id: 1,
      question_type: 'mcq',
      question_text: '```c\nint x = 1;\n```\nWhat is output?',
      question_image_url: null,
      options: ['| A | B |\n|---|---|\n| 1 | 2 |', 'Plain'],
      option_images: null,
      order_index: 0,
      marks: 1,
      negative_marks: 0.33,
      subject: 'C',
      topic: null,
      correct_answer: 'A',
    }

    const { container } = render(
      <QuestionCard
        q={question}
        idx={0}
        onDelete={vi.fn()}
        onUpdate={vi.fn()}
        onUploadImage={vi.fn()}
        onDeleteImage={vi.fn()}
      />
    )

    expect(container.querySelector('p pre, p table, p div')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Q1/i }))

    expect(container.querySelector('pre.code-block')).toBeInTheDocument()
    expect(container.querySelector('table.math-table')).toBeInTheDocument()
    expect(container.querySelector('p pre, p table, p div')).not.toBeInTheDocument()

    const nestingErrors = errorSpy.mock.calls.filter(args =>
      args.some(arg => typeof arg === 'string' && /validateDOMNesting|cannot be a descendant|cannot contain a nested/i.test(arg))
    )
    expect(nestingErrors).toHaveLength(0)
  })
})
