import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const client = vi.hoisted(() => ({
  startSentry: vi.fn(),
  captureReactError: vi.fn(),
}))

vi.mock('./sentryClient', () => client)

const DSN = 'https://key@o1.ingest.sentry.io/1'

// The module caches its load promise, so each test gets a fresh copy of it.
async function loadModules() {
  vi.resetModules()
  const sentry = await import('./sentry')
  return { sentry }
}

function setReadyState(state: DocumentReadyState) {
  vi.spyOn(document, 'readyState', 'get').mockReturnValue(state)
}

describe('sentry loader', () => {
  beforeEach(() => {
    client.startSentry.mockReset()
    client.captureReactError.mockReset()
    vi.stubEnv('VITE_SENTRY_DSN', DSN)
    setReadyState('complete')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('does nothing without a DSN', async () => {
    vi.stubEnv('VITE_SENTRY_DSN', '')
    const { sentry } = await loadModules()

    sentry.initSentry()
    sentry.captureRenderError(new Error('boom'), 'stack')
    await Promise.resolve()

    expect(client.startSentry).not.toHaveBeenCalled()
    expect(client.captureReactError).not.toHaveBeenCalled()
  })

  it('starts via idle scheduling when the page has already loaded', async () => {
    const scheduled: Array<() => void> = []
    const ricMock = vi.fn((cb: () => void) => {
      scheduled.push(cb)
      return 1
    })
    Object.defineProperty(window, 'requestIdleCallback', { value: ricMock, configurable: true, writable: true })

    try {
      const { sentry } = await loadModules()
      sentry.initSentry()

      expect(ricMock).toHaveBeenCalledWith(expect.any(Function), { timeout: 2000 })
      expect(client.startSentry).not.toHaveBeenCalled()

      scheduled[0]()
      await vi.waitFor(() => expect(client.startSentry).toHaveBeenCalledWith(DSN))
    } finally {
      Reflect.deleteProperty(window, 'requestIdleCallback')
    }
  })

  it('waits for the load event before starting', async () => {
    setReadyState('loading')
    const { sentry } = await loadModules()

    sentry.initSentry()
    await Promise.resolve()
    expect(client.startSentry).not.toHaveBeenCalled()

    window.dispatchEvent(new Event('load'))
    await vi.waitFor(() => expect(client.startSentry).toHaveBeenCalledWith(DSN))
  })

  it('reports a render crash even if the load event has not fired yet', async () => {
    setReadyState('loading')
    const { sentry } = await loadModules()
    const error = new Error('render crash')

    sentry.captureRenderError(error, '\n    at Broken')

    await vi.waitFor(() =>
      expect(client.captureReactError).toHaveBeenCalledWith(error, '\n    at Broken'),
    )
    expect(client.startSentry).toHaveBeenCalledTimes(1)
  })

  it('initialises the SDK only once', async () => {
    const { sentry } = await loadModules()

    sentry.initSentry()
    sentry.captureRenderError(new Error('a'))
    sentry.captureRenderError(new Error('b'))

    await vi.waitFor(() => expect(client.captureReactError).toHaveBeenCalledTimes(2))
    expect(client.startSentry).toHaveBeenCalledTimes(1)
  })

  it('never throws into the app when the SDK fails to start', async () => {
    const { sentry } = await loadModules()
    client.startSentry.mockImplementation(() => {
      throw new Error('init failed')
    })

    expect(() => sentry.captureRenderError(new Error('boom'))).not.toThrow()

    await vi.waitFor(() => expect(client.startSentry).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(client.captureReactError).not.toHaveBeenCalled()
  })
})
