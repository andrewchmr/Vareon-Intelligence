# `apps/web` -- CTI Platform frontend

Next.js App Router + TypeScript (a rewrite of `ScraperNewsWeb`'s old vanilla
JS/Jinja2). See `CLAUDE.md` for the shadcn/ui gotchas (Base UI, not Radix).

## Running dev

Needs `cti-api` (FastAPI) running first on `API_BASE_URL` (default
`http://localhost:8000`, `.env.local`) -- Next.js acts as a BFF (Backend For
Frontend): the browser never calls `cti-api` directly, everything goes through
`app/api/proxy/[...path]` (read `src/proxy.ts` + `src/lib/auth/session.ts`
for the architectural reasoning).

```bash
pnpm install
pnpm dev
```

## Regenerating the API types

`src/lib/api/schema.d.ts` is generated from `docs/openapi.json` (repo root,
produced in Phase 7.7). Re-run it after the backend adds or changes an endpoint:

```bash
pnpm run gen:api
```

## API docs page (`/api-docs`)

An interactive reference for every `cti-api` endpoint, open to every signed-in user (masthead
"More ▾" → API docs). It reads the spec live from the running API (`GET /openapi.json` through
`/api/proxy`), so it always matches the deployed version rather than the committed
`docs/openapi.json`.

"Send request" goes through `/api/proxy` like the rest of the UI: the proxy adds
`Authorization: Bearer` from the session cookie and the active `X-Client-ID`, so you test with your
existing account and no token is copied anywhere. Your role's permissions still apply (expect 403
for endpoints you cannot use). Notes:

- Write methods show a warning; `DELETE` asks for confirmation. They change live data.
- Machine endpoints (`/api/v2/*`, `/taxii2/*`) accept only scoped API tokens, so the page documents
  them but does not send them (a 401 would end the session). Use curl with a token from
  Admin → API tokens.
- Multipart/form bodies (uploads) are not supported on this page.

Code: `src/components/api-docs/`, pure helpers in `src/lib/api-docs/openapi.ts` (tested by
`tests/unit/api-docs-openapi.test.mjs`).
