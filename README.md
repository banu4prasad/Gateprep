---
title: Gateprep
sdk: docker
app_port: 7860
---

# GATE Prep Platform v2

A complete GATE exam preparation platform.

## Features
- Admin panel (users, tests, series, checklist)
- GATE-style test interface (fullscreen, tab detection, scientific calculator)
- Timed tests with auto-submit
- Leaderboard (first attempt only)
- Test series
- Bookmarks with notes
---

## Quick Start (Docker)

```bash
docker compose up --build
# Frontend: http://localhost:5173
# API Docs: http://localhost:8000/docs
```
---

## Manual Setup

### Backend
```bash
cd backend
python -m venv venv
venv\Scripts\activate        # Windows
source venv/bin/activate     # Mac/Linux
pip install -r requirements-dev.txt  # or requirements.txt for runtime only
# Create .env and edit with your values
python -m uvicorn app.main:app --reload --port 8000
```

### Frontend
```bash
cd frontend
npm install
# Create .env file:
echo "VITE_API_URL=http://localhost:8000" > .env
npm run dev
```

### Checks
```bash
cd frontend
npm run typecheck
npm test
npm run build  # runs tsc --noEmit, then vite build
```

### API types
Install backend dependencies from `backend/requirements.txt`, then regenerate the committed OpenAPI types:
```bash
cd backend
python -m venv venv
source venv/bin/activate
pip install -r requirements.txt
cd ../frontend
npm run gen:api
git diff --exit-code -- src/api/schema.d.ts
```

---

## Environment Variables (backend/.env)

```
DATABASE_URL=postgresql+psycopg2://postgres.<project-ref>:<URL_ENCODED_PASSWORD>@aws-1-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require
SECRET_KEY=your-32-char-secret-key
ALGORITHM=HS256
ACCESS_TOKEN_EXPIRE_MINUTES=480
CORS_ORIGINS=http://localhost:5173
FRONTEND_URL=
PASSWORD_RESET_EXPIRE_MINUTES=30
UPLOAD_DIR=uploads
AUTH_COOKIE_SECURE=false
AUTH_COOKIE_SAMESITE=lax

CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret
PROXY_SHARED_SECRET=
```

For Supabase passwords, URL-encode special characters before adding them to
`DATABASE_URL`:

```
@ -> %40
# -> %23
/ -> %2F
: -> %3A
& -> %26
+ -> %2B
% -> %25
```

The backend reads `DATABASE_URL` from the environment, normalizes
`postgresql://` URLs to `postgresql+psycopg2://`, and adds `sslmode=require`
for remote Postgres hosts.

---

## Deployment

### Database: Supabase
1. Create a Supabase project.
2. Open Project Settings -> Database -> Connection string.
3. Use the pooler URL on port `6543`.
4. URL-encode the database password before adding it to `DATABASE_URL`.


### Backend: Hugging Face Spaces
Create a Docker Space using the repository root. The root `Dockerfile` runs the
FastAPI backend with:

```
uvicorn app.main:app --host 0.0.0.0 --port 7860
```

Set these Hugging Face Space secrets or variables:

```
DATABASE_URL=postgresql+psycopg2://postgres.<project-ref>:<URL_ENCODED_PASSWORD>@aws-1-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require
SECRET_KEY=your-32-char-secret-key
ALGORITHM=HS256
ACCESS_TOKEN_EXPIRE_MINUTES=480
UPLOAD_DIR=/data/uploads
CORS_ORIGINS=http://localhost:5173
FRONTEND_URL=http://localhost:5173
PASSWORD_RESET_EXPIRE_MINUTES=30
AUTH_COOKIE_SECURE=true
AUTH_COOKIE_SAMESITE=none
CLOUDINARY_CLOUD_NAME=your_cloud_name
CLOUDINARY_API_KEY=your_api_key
CLOUDINARY_API_SECRET=your_api_secret
PROXY_SHARED_SECRET=your-32-char-proxy-shared-secret
```

`UPLOAD_DIR=/data/uploads` is supported by the Docker image. The image creates
`/data/uploads` and gives the Hugging Face user ownership before the app starts.

### Frontend: Vercel
1. Connect GitHub repo
2. Root dir: `frontend`
3. Add env:

```
VITE_API_URL=https://hfusername-gateprep.hf.space
API_PROXY_TARGET=https://hfusername-gateprep.hf.space
PROXY_SHARED_SECRET=your-32-char-proxy-shared-secret
```

Set `PROXY_SHARED_SECRET` to the **same value** on both Hugging Face Spaces and Vercel so `frontend/api/proxy.js` can forward the verified client IP (`X-Client-IP`) without all proxied users sharing Vercel's egress IP bucket. At least 32 characters is recommended (shorter non-empty secrets trigger a backend startup warning). When rotating the secret, update one side and then the other promptly: while the two sides differ there is a brief fallback to the shared egress bucket, and mismatches appear in the HF logs as an `"Ignoring X-Client-IP"` warning (throttled to once per 60 seconds).

For production CORS, set this in the Hugging Face backend environment:

```
CORS_ORIGINS=http://localhost:5173
AUTH_COOKIE_SECURE=true
AUTH_COOKIE_SAMESITE=none
```

Use `AUTH_COOKIE_SAMESITE=strict` only when the frontend and backend are served
from the same site, such as behind one HTTPS reverse proxy. Cross-site frontend
and API deployments need `SameSite=None; Secure` or the browser will log in
successfully but omit the cookie on the next API request.

Render wake-up cron instructions are obsolete for the Hugging Face Spaces
backend.

### Error monitoring: Sentry (optional)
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

---

## First Login
Register at /register — first user is auto admin.
Admin approves other users as aspirants from Users page.
