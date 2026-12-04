/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Sentry DSN for the browser SDK. Unset disables Sentry entirely. */
  readonly VITE_SENTRY_DSN?: string
  /** Overrides the Sentry environment (defaults to the Vite mode). */
  readonly VITE_SENTRY_ENVIRONMENT?: string
}
