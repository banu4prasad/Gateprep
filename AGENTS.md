# Gateprep

Backend: FastAPI, SQLAlchemy 2, Alembic, Postgres (Supabase), JWT cookie auth, Cloudinary (question images).
Frontend: React 19, Vite, Tailwind, SWR, React Router.
Repo and these files disagree → trust repo, fix the file.

Area rules: `frontend/AGENTS.md`, `backend/AGENTS.md`. Read the one for the area you touch.

## Priorities

1. Correctness of test-taking, scoring, attempts, auth, admin.
2. Never break cookie auth or CORS. Never expose secrets or weaken security settings.
3. Small scoped edits. No unrelated refactors, renames, or file moves. Behavior changes and refactors go in separate PRs.
4. Match existing UI and patterns. No redesign, no new state/form library unless asked.

## Security

- Never commit secrets or `.env` values. Local `.env` is private.
- Handle with care: `DATABASE_URL`, `SECRET_KEY`, Cloudinary credentials, CORS, `AUTH_COOKIE_SECURE`, `AUTH_COOKIE_SAMESITE`.
- `PROXY_SHARED_SECRET` must match between HF and Vercel (≥32 chars). Rotation causes brief fallback to the shared bucket and `"Ignoring X-Client-IP"` warnings.

## Validation

- Frontend (required): `cd frontend && npm run typecheck && npm test`. UI changes also `npm run build` (runs `tsc --noEmit` first). Colour changes: `npm run audit:contrast`. No lint script.
- Backend: `cd backend && pytest`. Add or update tests for logic changes; for bug fixes, reproduce with a failing test first when feasible.
- Startup, migration, or dependency changes: `cd backend && python -m uvicorn app.main:app --port 8000`.
- Cross-boundary changes only: `docker compose up --build` (heavy).
- Change touches frontend and backend → say so.
- No coverage claims unless measured. No doc updates unless the task needs them.