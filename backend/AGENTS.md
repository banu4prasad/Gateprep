# Backend (`backend/app`)

- Validate input at API boundaries. Keep admin authorization intact. Do not leak internal errors to clients.
- Schema change → add Alembic migration (`backend/alembic/`).
- Preserve scoring and attempt integrity.
- Route, request model, or response model change → `cd frontend && npm run gen:api` and commit `frontend/src/api/schema.d.ts`. CI fails if stale. Prefer adding a response model over hand-typing in `frontend/src/types/api.ts` (`// TODO(response_model)`).