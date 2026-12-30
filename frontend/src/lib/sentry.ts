type SentryClient = typeof import('./sentryClient')

let clientPromise: Promise<SentryClient | null> | null = null

/**
 * Loads and initialises the browser SDK once. Resolves to `null` when
 * `VITE_SENTRY_DSN` is unset (local dev, tests, CI, previews) or the chunk
 * fails to load, so callers never have to handle a Sentry failure.
 *
 * The SDK is a lazy chunk on purpose: bundled statically it adds ~58 KB gzip
 * to the initial load, which would undo the LCP work. With no DSN at build time
 * the dynamic import below is dead code and the chunk is not emitted at all.
 *
 * Release: `sentryReleaseMetaPlugin` (see `vite.config.js`) writes a
 * `<meta name="sentry-release">` tag into the built `index.html`, and
 * `sentryClient.ts` reads it (falling back to `VITE_SENTRY_RELEASE`) so no
 * inline `<script>` tag is injected and chunk hashes stay stable.
 */
function loadSentry(): Promise<SentryClient | null> {
  const dsn = import.meta.env.VITE_SENTRY_DSN
  if (!dsn) return Promise.resolve(null)

  clientPromise ??= import('./sentryClient')
    .then((client) => {
      client.startSentry(dsn)
      return client
    })
    .catch(() => null)

  return clientPromise
}

/**
 * Starts Sentry once the page has finished loading, so the SDK download never
 * competes with first paint. Global error and unhandled-rejection capture
 * begins when it resolves; render crashes before that are still reported
 * because `captureRenderError` loads the SDK on demand.
 */
export function initSentry(): void {
  if (!import.meta.env.VITE_SENTRY_DSN) return

  const scheduleLoad = () => {
    const run = () => {
      void loadSentry()
    }
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(run, { timeout: 2000 })
      return
    }
    window.setTimeout(run, 200)
  }

  if (document.readyState === 'complete') {
    scheduleLoad()
  } else {
    window.addEventListener('load', scheduleLoad, { once: true })
  }
}

/** Reports a React render crash caught by `AppErrorBoundary`. No-op without a DSN. */
export function captureRenderError(error: Error, componentStack?: string | null): void {
  void loadSentry().then((client) => {
    client?.captureReactError(error, componentStack)
  })
}
