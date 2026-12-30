import { describe, expect, it } from 'vitest'
import { getRouteTitle } from './useDocumentTitle'

describe('getRouteTitle', () => {
  it('maps routes to human-readable page titles', () => {
    expect(getRouteTitle('/settings')).toBe('Account Settings')
    expect(getRouteTitle('/tests/42/leaderboard')).toBe('Leaderboard')
  })
})
