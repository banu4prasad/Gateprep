import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import QuestionForm from './QuestionForm'
import QuestionEditForm from './QuestionEditForm'
import type { AdminQuestion } from './questionUtils'

vi.mock('react-hot-toast', () => ({
  default: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const fillValidMcqFields = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(screen.getByPlaceholderText('Enter question...'), 'What is 1 + 1?')
  await user.type(screen.getByPlaceholderText('Option A'), '1')
  await user.type(screen.getByPlaceholderText('Option B'), '2')
  await user.type(screen.getByPlaceholderText('Option C'), '3')
  await user.type(screen.getByPlaceholderText('Option D'), '4')
}

const makeAdminQuestion = (overrides: Partial<AdminQuestion> = {}): AdminQuestion => ({
  id: 10,
  question_type: 'mcq',
  question_text: 'Loaded question?',
  question_image_url: null,
  options: ['Opt A', 'Opt B', 'Opt C', 'Opt D'],
  option_images: null,
  order_index: 0,
  marks: 1,
  negative_marks: 0.33,
  subject: 'Algorithms',
  topic: 'Trees',
  correct_answer: 'A',
  ...overrides,
})

describe('QuestionForm penalty behavior', () => {
  it('moves default negative_marks from 0.33 to 0.67 when marks change from 1 to 2 and submits updated payload', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn().mockResolvedValue(undefined)
    render(<QuestionForm onAdd={onAdd} onClose={vi.fn()} />)

    const marksInput = screen.getByLabelText('Marks')
    const negInput = screen.getByLabelText('Neg. Marks')
    expect(negInput).toHaveValue(0.33)

    await user.clear(marksInput)
    await user.type(marksInput, '2')
    expect(negInput).toHaveValue(0.67)

    await fillValidMcqFields(user)
    await user.click(screen.getByRole('button', { name: 'Add Question' }))

    expect(onAdd).toHaveBeenCalledTimes(1)
    expect(onAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        question_type: 'mcq',
        marks: 2,
        negative_marks: 0.67,
      }),
    )
  })

  it('keeps deliberate 0 negative_marks when marks changes and submits 0', async () => {
    const user = userEvent.setup()
    const onAdd = vi.fn().mockResolvedValue(undefined)
    render(<QuestionForm onAdd={onAdd} onClose={vi.fn()} />)

    const marksInput = screen.getByLabelText('Marks')
    const negInput = screen.getByLabelText('Neg. Marks')

    await user.clear(negInput)
    expect(negInput).toHaveValue(0)

    await user.clear(marksInput)
    await user.type(marksInput, '2')
    expect(negInput).toHaveValue(0)

    await fillValidMcqFields(user)
    await user.click(screen.getByRole('button', { name: 'Add Question' }))

    expect(onAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        marks: 2,
        negative_marks: 0,
      }),
    )
  })

  it('keeps custom 0.5 negative_marks unchanged when marks changes', async () => {
    const user = userEvent.setup()
    render(<QuestionForm onAdd={vi.fn()} onClose={vi.fn()} />)

    const marksInput = screen.getByLabelText('Marks')
    const negInput = screen.getByLabelText('Neg. Marks')

    await user.clear(negInput)
    await user.type(negInput, '0.5')
    expect(negInput).toHaveValue(0.5)

    await user.clear(marksInput)
    await user.type(marksInput, '2')
    expect(negInput).toHaveValue(0.5)
  })

  it('sets defaultMcqPenalty(currentMarks) when switching type to mcq at marks 2 and 0 for msq/nat', async () => {
    const user = userEvent.setup()
    render(<QuestionForm onAdd={vi.fn()} onClose={vi.fn()} />)

    const marksInput = screen.getByLabelText('Marks')
    const negInput = screen.getByLabelText('Neg. Marks')

    await user.clear(marksInput)
    await user.type(marksInput, '2')
    expect(negInput).toHaveValue(0.67)

    await user.click(screen.getByRole('combobox'))
    await user.click(screen.getByRole('option', { name: 'NAT (Numerical)' }))
    expect(negInput).toHaveValue(0)
    expect(negInput).toBeDisabled()

    await user.click(screen.getByRole('combobox'))
    await user.click(screen.getByRole('option', { name: 'MCQ (Single)' }))
    expect(negInput).toHaveValue(0.67)
    expect(negInput).not.toBeDisabled()

    await user.click(screen.getByRole('combobox'))
    await user.click(screen.getByRole('option', { name: 'MSQ (Multi)' }))
    expect(negInput).toHaveValue(0)
    expect(negInput).toBeDisabled()
  })
})

describe('QuestionEditForm penalty behavior', () => {
  it('preserves a loaded penalty on mount without recalculating it', () => {
    render(
      <QuestionEditForm
        question={makeAdminQuestion({ marks: 2, negative_marks: 0.33 })}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />,
    )

    expect(screen.getByLabelText('Marks')).toHaveValue(2)
    expect(screen.getByLabelText('Neg. Marks')).toHaveValue(0.33)
  })

  it('updates default 0.33 to 0.67 when marks changes from 1 to 2 and submits expected penalty', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(
      <QuestionEditForm
        question={makeAdminQuestion({ marks: 1, negative_marks: 0.33 })}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    )

    const marksInput = screen.getByLabelText('Marks')
    const negInput = screen.getByLabelText('Neg. Marks')

    await user.clear(marksInput)
    await user.type(marksInput, '2')
    expect(negInput).toHaveValue(0.67)

    await user.click(screen.getByRole('button', { name: 'Save Question' }))

    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        question_type: 'mcq',
        marks: 2,
        negative_marks: 0.67,
      }),
    )
  })

  it('preserves deliberate 0 and custom 0.5 penalties when marks changes', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue(undefined)
    const { rerender } = render(
      <QuestionEditForm
        question={makeAdminQuestion({ marks: 1, negative_marks: 0 })}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    )

    const marksInput = screen.getByLabelText('Marks')
    const negInput = screen.getByLabelText('Neg. Marks')
    await user.clear(marksInput)
    await user.type(marksInput, '2')
    expect(negInput).toHaveValue(0)
    await user.click(screen.getByRole('button', { name: 'Save Question' }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ marks: 2, negative_marks: 0 }))

    rerender(
      <QuestionEditForm
        key="custom"
        question={makeAdminQuestion({ id: 11, marks: 1, negative_marks: 0.5 })}
        onSave={onSave}
        onCancel={vi.fn()}
      />,
    )
    await user.clear(screen.getByLabelText('Marks'))
    await user.type(screen.getByLabelText('Marks'), '2')
    expect(screen.getByLabelText('Neg. Marks')).toHaveValue(0.5)
  })

  it('sets defaultMcqPenalty(2) = 0.67 when switching loaded NAT question to mcq', async () => {
    const user = userEvent.setup()
    render(
      <QuestionEditForm
        question={makeAdminQuestion({
          question_type: 'nat',
          options: [],
          correct_answer: '42',
          marks: 2,
          negative_marks: 0,
        })}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />,
    )

    const negInput = screen.getByLabelText('Neg. Marks')
    expect(negInput).toHaveValue(0)

    await user.click(screen.getByRole('combobox'))
    await user.click(screen.getByRole('option', { name: 'MCQ (Single)' }))
    expect(negInput).toHaveValue(0.67)
  })
})
