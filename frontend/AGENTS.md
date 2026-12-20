# Frontend (`frontend/src`)

- Strict TypeScript only. Retained JS (outside `tsconfig.json` `include`): `vite.config.js`, `postcss.config.js`, `api/proxy.js`, `api/proxy.test.js`. Do not convert without updating `tsconfig.json` and the build.
- Use `unknown` + narrowing, never `any`. No `@ts-ignore`. No `as` except `as const`; use generated API types and runtime guards at external boundaries.
- `@ts-expect-error` only as `// @ts-expect-error TODO(null-safety): <exact case and runtime result>`. CI budget lives in `.github/workflows/e2e.yml`. Lower it when you remove one, never raise it.
- `src/api/schema.d.ts` is generated from the backend OpenAPI schema and committed. After a backend route, request model, or response model change: `cd frontend && npm run gen:api` and commit. CI fails if stale.
- Routes without a response model use hand-typed shapes in `src/types/api.ts` marked `// TODO(response_model)`. Fix by adding a backend response model.
- Exam UX (timer, fullscreen, tab detection, calculator, bookmarks, submit) is fragile. Keep keyboard and a11y behavior intact.