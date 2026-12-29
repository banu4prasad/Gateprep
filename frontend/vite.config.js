import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'
import { visualizer } from 'rollup-plugin-visualizer'
import browserslist from 'browserslist'
import { browserslistToTargets } from 'lightningcss'
import tailwindcss from '@tailwindcss/vite'
import { sentryVitePlugin } from '@sentry/vite-plugin'

const sentryRelease =
  process.env.VERCEL_GIT_COMMIT_SHA || process.env.SENTRY_RELEASE || ''

// Release + source map upload runs only when SENTRY_AUTH_TOKEN is set (the
// Vercel Production build). Without it local builds, CI and previews make no
// network calls and emit no .map files.
const sentryPlugin = process.env.SENTRY_AUTH_TOKEN
  ? sentryVitePlugin({
      authToken: process.env.SENTRY_AUTH_TOKEN,
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT_FRONTEND || 'gateprep-frontend',
      release: {
        // Same commit SHA the "Sentry Release" workflow uses (github.sha).
        // Unset outside Vercel: the plugin then falls back to the git HEAD SHA.
        name: sentryRelease || undefined,
        // Disable inline script injection so CSP script-src needs no
        // 'unsafe-inline' or per-commit SHA-256 hashes. sentryReleaseMetaPlugin
        // writes a <meta name="sentry-release"> tag read by src/lib/sentryClient.ts,
        // keeping JS chunk hashes stable across releases.
        inject: false,
      },
      // The plugin turns on hidden source maps itself, uploads them, then
      // removes them from dist/, so they are never served publicly.
      // A Sentry outage or bad token must not block a production deploy.
      errorHandler: (err) => {
        console.warn(`[sentry] release/source map step failed; continuing build: ${err.message}`)
      },
    })
  : null

const sentryReleaseMetaPlugin =
  process.env.SENTRY_AUTH_TOKEN && sentryRelease
    ? {
        name: 'gateprep-sentry-release-meta',
        transformIndexHtml() {
          return [
            {
              tag: 'meta',
              attrs: { name: 'sentry-release', content: sentryRelease },
              injectTo: 'head',
            },
          ]
        },
      }
    : null

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  plugins: [
    tailwindcss(),
    react({ exclude: /\/src\/main\.tsx$/ }),
    visualizer({
      filename: 'stats.html',
      gzipSize: true,
      brotliSize: true,
    }),
    sentryPlugin,
    sentryReleaseMetaPlugin,
  ],
  css: {
    transformer: 'lightningcss',
    lightningcss: {
      targets: browserslistToTargets(browserslist('>= 0.25%, not dead')),
    },
  },

  server: { port: 5173 },
  preview: {
    port: 4173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{js,ts,jsx,tsx}', 'api/**/*.test.{js,ts}'],
    environmentMatchGlobs: [
      ['api/**', 'node'],
    ],
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            // Sentry is a lazy chunk (see src/lib/sentry.ts). Its path contains
            // "react", so opt it out here or it would be pulled into 'vendor'.
            if (id.includes('/node_modules/@sentry/')) {
              return undefined;
            }
            if (id.includes('react') || id.includes('react-dom') || id.includes('react-router-dom')) {
              return 'vendor';
            }
            if (id.includes('react-hot-toast') || id.includes('clsx')) {
              return 'ui';
            }
            if (id.includes('lucide-react')) {
              return 'icons';
            }
          }
        },
      },
    },
  },
})
