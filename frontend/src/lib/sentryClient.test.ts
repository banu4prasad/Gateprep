import { afterEach, describe, expect, it, vi } from 'vitest'

const sdk = vi.hoisted(() => ({
  init: vi.fn(),
  browserTracingIntegration: vi.fn(() => ({ name: 'BrowserTracing' })),
  captureException: vi.fn(),
}))

vi.mock('@sentry/react', () => sdk)

import { captureReactError, startSentry } from './sentryClient'

describe('sentryClient', () => {
  afterEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
  })

  it('initialises with tracing, no user identity and no HTTP bodies', () => {
    startSentry('https://key@o1.ingest.sentry.io/1')

    expect(sdk.init).toHaveBeenCalledTimes(1)
    const options = sdk.init.mock.calls[0]?.[0]
    expect(options).toMatchObject({
      dsn: 'https://key@o1.ingest.sentry.io/1',
      tracesSampleRate: 0.1,
      dataCollection: { userInfo: false, httpBodies: [] },
    })
    expect(options.integrations).toEqual([{ name: 'BrowserTracing' }])
    // Left at the SDK default (same-origin only) so cross-origin dev calls keep
    // passing the backend's CORS allow-list. Replay is deliberately not enabled.
    expect(options).not.toHaveProperty('tracePropagationTargets')
    expect(options).not.toHaveProperty('replaysSessionSampleRate')
  })

  it('uses VITE_SENTRY_ENVIRONMENT when set, otherwise the Vite mode', () => {
    vi.stubEnv('VITE_SENTRY_ENVIRONMENT', 'staging')
    startSentry('dsn')
    expect(sdk.init.mock.calls[0]?.[0].environment).toBe('staging')

    vi.stubEnv('VITE_SENTRY_ENVIRONMENT', '')
    startSentry('dsn')
    expect(sdk.init.mock.calls[1]?.[0].environment).toBe(import.meta.env.MODE)
  })

  it('attaches the component stack to captured render errors', () => {
    const error = new Error('boom')

    captureReactError(error, '\n    at Broken')

    expect(sdk.captureException).toHaveBeenCalledWith(error, {
      contexts: { react: { componentStack: '\n    at Broken' } },
    })
  })
})
