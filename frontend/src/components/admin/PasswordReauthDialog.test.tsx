import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import PasswordReauthDialog from './PasswordReauthDialog'

afterEach(() => {
  cleanup()
})

describe('PasswordReauthDialog', () => {
  it('submits entered admin password and clears the input field', async () => {
    const onConfirm = vi.fn(async () => {})
    const onCancel = vi.fn()

    render(
      <PasswordReauthDialog
        open
        loading={false}
        targetLabel="Student (student@example.com)"
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    )

    const input = screen.getByLabelText<HTMLInputElement>('Admin password')
    fireEvent.change(input, { target: { value: 'AdminReauth#1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate Reset Link' }))

    await waitFor(() => {
      expect(onConfirm).toHaveBeenCalledWith('AdminReauth#1')
    })
    expect(input.value).toBe('')
  })

  it('clears entered password when dialog closes', () => {
    const onConfirm = vi.fn(async () => {})
    const onCancel = vi.fn()

    const { rerender } = render(
      <PasswordReauthDialog
        open
        loading={false}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    )

    const input = screen.getByLabelText<HTMLInputElement>('Admin password')
    fireEvent.change(input, { target: { value: 'secret-value' } })

    rerender(
      <PasswordReauthDialog
        open={false}
        loading={false}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    )
    rerender(
      <PasswordReauthDialog
        open
        loading={false}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    )

    expect(screen.getByLabelText<HTMLInputElement>('Admin password').value).toBe('')
  })
})
