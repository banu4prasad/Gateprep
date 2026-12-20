# Error monitoring: Sentry (optional)

Sentry is off unless a DSN is set, so local dev, tests, CI and previews send
nothing.

1. In Sentry, create two projects: `gateprep-backend` (FastAPI) and
   `gateprep-frontend` (React). Under Settings -> Integrations -> GitHub, install
   the integration and add this repository so events link to suspect commits.
2. Create an Organization Token (Settings -> Developer Settings -> Organization
   Tokens).
3. GitHub repo secrets `SENTRY_AUTH_TOKEN` and `SENTRY_ORG` (org slug). The
   `Sentry Release` workflow then registers every push to `main` as a release.
4. Hugging Face Space variables: `SENTRY_DSN` (backend project), plus optional
   `SENTRY_ENVIRONMENT` (default `production`), `SENTRY_TRACES_SAMPLE_RATE`
   (default `0.1`), `SENTRY_PROFILE_SESSION_SAMPLE_RATE` (default `0.0`; set > 0
   only on a plan with Continuous Profiling quota), and `SENTRY_RELEASE` (the
   commit SHA, to match the release above; Spaces do not expose it automatically).
5. Vercel, **Production scope only**: `VITE_SENTRY_DSN` (frontend project),
   `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`. A build with the token uploads source maps
   and deletes them from the output; without it nothing is uploaded.

Privacy: events carry no cookies, `Authorization` header, request bodies, user
IP or stack-frame variables. sentry-sdk 3 sends all of those by default, so
`backend/app/core/sentry.py` turns them off and `backend/tests/test_sentry.py`
fails if that regresses. Expected 4xx responses (401, 403, 404, 422, 429) are
never reported.

The browser SDK is a lazy chunk loaded after the page has finished loading
(about 55 KB gzip, not part of the initial bundle).

To check the backend locally, from `backend/` with a DSN in `.env`:

```
python -c "import app.main, sentry_sdk; sentry_sdk.capture_message('backend test'); sentry_sdk.flush()"
```

For the frontend, open the deployed site's console and run
`setTimeout(() => { throw new Error('frontend test') })`.
