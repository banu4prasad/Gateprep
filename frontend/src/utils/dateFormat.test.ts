import { describe, expect, it } from 'vitest'
import { formatDateIN } from './dateFormat'

describe('formatDateIN', () => {
  it('formats ISO dates consistently with day-first Indian locale', () => {
    expect(formatDateIN('2025-02-14T00:00:00Z')).toBe('14 Feb 2025')
  })
})
