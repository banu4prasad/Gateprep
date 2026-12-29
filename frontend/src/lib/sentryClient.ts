// Only ever loaded through the dynamic import in `./sentry`. Named imports (not
// `import('@sentry/react')` directly) so the bundler keeps just what is used here
// instead of every export of the SDK.
import { browserTracingIntegration, captureException, init } from '@sentry/react'

function getSentryRelease(): string | undefined {
  const metaContent = document
    .querySelector('meta[name="sentry-release"]')
    ?.getAttribute('content')
    ?.trim()
  if (metaContent) return metaContent
  const envRelease = import.meta.env.VITE_SENTRY_RELEASE?.trim()
  return envRelease || undefined
}

export function startSentry(dsn: string): void {
  const release = getSentryRelease()
  init({
    dsn,
    ...(release ? { release } : {}),
    environment: import.meta.env.VITE_SENTRY_ENVIRONMENT || import.meta.env.MODE,
    integrations: [browserTracingIntegration()],
    tracesSampleRate: 0.1,
    // `tracePropagationTargets` stays at its default (same-origin only). In
    // production every API call is the same-origin `/api/*` Vercel proxy, which
    // forwards `sentry-trace`/`baggage` to FastAPI. Cross-origin calls (local dev
    // against :8000) get no trace headers, so the backend's CORS `allow_headers`
    // allow-list never sees them and preflights keep passing.
    //
    // Collect no user identity (IP) and no HTTP bodies: the app handles
    // passwords, reset tokens and exam answers.
    dataCollection: {
      userInfo: false,
      httpBodies: [],
    },
  })
}

export function captureReactError(error: Error, componentStack?: string | null): void {
  captureException(error, { contexts: { react: { componentStack } } })
}
