---
title: Gateprep
sdk: docker
app_port: 7860
---

# GATE Prep Platform v2

A complete GATE exam preparation platform.

## Features
- Admin panel (users, tests, series, checklist)
- GATE-style test interface (with scientific calculator)
- Timed tests, Leaderboard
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
See [Environment variables](docs/deployment.md#environment-variables) for the
backend `.env` template, Supabase URL encoding, and database URL behavior.

---

## Deployment
For Supabase, Hugging Face Spaces, and Vercel deployment steps and production
configuration, see the [deployment guide](docs/deployment.md#deployment).

For optional Sentry setup, privacy details, and verification steps, see
[Error monitoring](docs/error-monitoring.md).

---

## First Login
Register at /register — first user is auto admin.
Admin approves other users as aspirants from Users page.
