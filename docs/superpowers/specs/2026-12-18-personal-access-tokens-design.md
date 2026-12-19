# Personal access tokens + Swagger API docs

Date: 2026-12-18. Status: approved 2026-12-18.

## Intent

Users want to call the cti-api from curl, Postman or their own scripts without logging in through
`POST /api/auth/login` every 8 hours (and SSO users cannot do that at all: they have no password).
They generate a **personal access token (PAT)** in the web UI and send it as
`Authorization: Bearer vrp_...`. A PAT acts **as that user**: the user's current role, permissions
and clients, looked up on every request, so a role change applies immediately and the token stops
working when the user is gone.

Alongside it, the in-app API docs page is replaced by a standard **Swagger UI** (the stock look,
not the app's design), opened in a new browser tab, where "Authorize" takes a PAT and the shown
`curl` is copyable as-is into a terminal or Postman.

## Goals

- Any logged-in user can create, list and revoke their own PATs from the web.
- A PAT works on every `/api/*` endpoint that a JWT works on, with the same RBAC result the user
  would get in the UI.
- Each PAT is either **read-only** (only `GET`/`HEAD`) or **full** (all methods), chosen at creation
  (user decision, option B).
- In prod, `https://<host>/api/<path>` reaches cti-api directly (user decision: nginx forwards all
  of `/api/` to cti-api), so the URL in Swagger and in curl is the same one that works from outside.
- `/api-docs` is a stock Swagger UI page in its own tab, without the app shell.

## Non-goals

- Changing machine API tokens (`vrn_`, `api_tokens`, `/admin/tokens`, `/api/v2/*`, TAXII). They stay
  as they are; PATs are a separate table and prefix.
- Per-endpoint or per-permission scopes on a PAT (only read-only vs full).
- A user disable/delete feature (none exists today; see Constraints).
- Changing how the web UI itself authenticates (httpOnly cookie JWT via `/api/proxy` stays).

## Anti-goals (would be a failure even if it works)

- A PAT that keeps privileges the user has lost (role downgraded, client removed, user removed).
- A PAT value that is stored, logged or audited in plaintext, or shown more than once.
- A read-only PAT that can change anything.
- A PAT being able to mint more PATs or change the password (stolen token must not entrench itself).
- Breaking the web app's own `/api/proxy/*` and `/api/auth/{login,logout,me}` routes in prod.

## Constraints (from the code today)

- `get_current_user` (`apps/api/src/cti_api/deps.py`) is JWT-only and needs no DB; role and
  `client_ids` come from the JWT payload. A PAT path must load the user from Postgres per request.
  `_role_permissions` is already cached 30 s per process.
- There is no delete-user or disable-user endpoint and `User` has no active flag. "Dies with the user"
  is implemented as an FK `ON DELETE CASCADE` plus a per-request "user row exists" check.
- Prod nginx (`docker/nginx/templates/cti.conf.template`, and `docker/ops/nginx-cti.conf.example`)
  today sends only `/taxii2/` and `/api/v2/` to cti-api; everything else goes to `web`.
- The web app owns four `/api/*` routes: `/api/proxy/[...path]`, `/api/auth/login`,
  `/api/auth/logout`, `/api/auth/me`. These must keep going to `web`. cti-api's own
  `/api/auth/login|logout|me` become unreachable from outside through the public host (they remain
  reachable inside the compose network, which is what `web` uses). PATs do not need them.
- `apps/web/src/proxy.ts` matcher excludes every path starting with `api`, which includes
  `/api-docs`; the new page must check the session itself (server-side) and redirect to `/login`.
- `Settings` has `extra="forbid"`; any new setting needs `.env.example` + `.env.prod.template` in the
  same commit. API contract files (`docs/openapi.json`, `apps/web/src/lib/api/schema.d.ts`) must be
  regenerated. New table needs a hand-written Alembic migration matching the model.
- `docs/openapi.json` already has an `apiToken` bearer security scheme (machine tokens).

## Approaches considered

How PATs reach cti-api from outside in prod:

1. **nginx forwards all `/api/` to cti-api, except the web's own four routes.** Clean URLs identical
   to the spec; Swagger can call the API same-origin. Costs a prod nginx config change and shadows
   cti-api's `/api/auth/login|logout|me` publicly. **Chosen by the user.**
2. Web proxy accepts a PAT (`/api/proxy/api/articles`). No nginx change, but ugly URLs that differ
   from the spec, and every PAT call pays a Next.js hop.
3. A new public prefix (`/rest/...` rewritten to `/api/...`). Clean, but curl paths differ from
   the spec paths.

PAT access level: full-only (simplest, leaked token = leaked account), **read-only or full chosen
per token (chosen)**, read-only only (cannot test write endpoints).

## Design

### Data

New table `personal_access_tokens` (model in `cti_core.db.models.auth`, repo in
`cti_core.db.repositories.auth`):

| column | notes |
|---|---|
| `id` | bigint PK |
| `user_id` | FK `users.id` `ON DELETE CASCADE`, indexed |
| `name` | 1-200 chars, user label |
| `token_prefix` | first 12 chars, shown in lists |
| `token_hash` | sha256 hex, unique (same hashing as `machine_auth.hash_token`) |
| `access` | `'read'` or `'full'` (check constraint) |
| `created_at`, `expires_at` (nullable), `last_used_at`, `revoked_at`, `revoked_by` | |

Token format: `vrp_` + `secrets.token_urlsafe(32)`. Plaintext returned only in the create response.

### Auth path (cti-api)

`get_current_user` branches on the bearer value:

- starts with `vrp_` → hash, load the token row joined to its user (with role and clients). Reject
  with the same `401 "Invalid or expired token"` when: no row, revoked, expired, or user missing.
  Build `AuthedUser` from the **live** user row: `role_name`, `client_ids` from `user_clients`,
  `force_pw_change` from the user (and the existing `_ALLOWED_WHILE_FORCED` rule applies).
  If `access == 'read'` and the method is not `GET`/`HEAD` → `403 "Read-only token"`.
- otherwise → the existing JWT path, unchanged.

The PAT path does not touch Redis. `last_used_at` is updated at most once per minute per token
(skip the write when the stored value is newer), so a busy script does not write on every request.

`AuthedUser` gains a marker of how the caller authenticated (e.g. `via: "jwt" | "pat"`), used to
refuse PAT callers on: PAT management endpoints, `change-password`, and `logout` (403
`"Not allowed with a personal access token"`).

Everything downstream (`require_permission`, `require_admin`, `effective_client_id`,
`ensure_client_access`) works unchanged because it reads `AuthedUser`.

### Endpoints (cti-api, new router `personal_tokens`)

Own tokens (any authenticated user, JWT only):

- `GET /api/auth/tokens` → list own tokens (no values), with computed `status`
  (`active` / `expired` / `revoked`, reuse the `token_status` idea).
- `POST /api/auth/tokens` `{name, access: "read"|"full", expires_in_days}` → 201 with the value once.
  `expires_in_days`: 1-365, default 90; no "never expires" option. Max 20 non-revoked tokens per user
  (409 beyond that).
- `DELETE /api/auth/tokens/{id}` → revoke own token (404 if not own).

Admin (permission `manage_users`):

- `GET /api/admin/personal-tokens` → all users' tokens with username.
- `DELETE /api/admin/personal-tokens/{id}` → revoke any token.

Audit log entries `pat_create` and `pat_revoke` (never the value). Admin password reset
(`/api/auth/users/{username}/reset-password`) and the user's own `change-password` both revoke all
that user's PATs; a role or client change
does not (it applies live anyway). These new routes must satisfy
`tests/unit/test_route_permissions.py`.

OpenAPI: add a second bearer security scheme (e.g. `bearerAuth`, description "JWT from login or a
personal access token `vrp_...`") attached via the user-auth dependency, so Swagger shows lock icons
and an Authorize box for it. Regenerate `docs/openapi.json` and `schema.d.ts`.

### Routing

- **nginx** (compose template `docker/nginx/templates/cti.conf.template`, which the compose `nginx`
  service builds, and the host-nginx alternative `docker/ops/nginx-cti.conf.example`): add
  `location /api/` → cti-api with the same headers as `/api/v2/`; add `location /api/proxy/` and
  `location ~ ^/api/auth/(login|logout|me)$` → web; add `location = /api/auth/init` → `return 404`
  (first-superadmin bootstrap must never be reachable from outside). Update the header comment
  (which today says the API is not published) and `tests/unit/test_nginx_template.py` to the new
  route list. Keep the existing `/api/v2/` block (harmless) or fold it into `/api/`.
- **Next.js dev parity**: a `fallback` rewrite in `next.config.ts` for `/api/:path*` →
  `${API_BASE_URL}/api/:path*`, so on `localhost:3000` (no nginx) `/api/articles` with a PAT also
  reaches cti-api. Fallback rewrites run only after no route matched, so the four web routes still win.

### Web: token page

A "Personal access tokens" page reachable from the avatar menu (`avatar-menu.tsx`), in the app shell:
table of own tokens (name, prefix, access, created, expires, last used, status, Revoke), and a
"Generate token" dialog (name, access read/full, expiry 30/90/180/365 days). After creating, show
the value once with a copy button and a ready `curl` example using `window.location.origin`.

Admin view: a "Personal tokens" section in `/admin/tokens` (or a tab there) listing all users'
PATs with Revoke, gated by `manage_users`.

### Web: Swagger API docs

- Replace the custom page (`components/api-docs/*`, `lib/api-docs/*`, `app/(app)/api-docs/*`) with a
  standalone route **outside the `(app)` group** at `/api-docs`, rendering stock Swagger UI with its
  default CSS (no app theme, no sidebar), spec from `/api/proxy/openapi.json`, `servers` set to
  `window.location.origin`.
- Server-side session check on that route; no session → redirect to `/login`.
- The "API docs" nav item opens it with `target="_blank" rel="noopener"`.
- Try it out: if the user filled Authorize (a PAT), the request goes as-is to
  `<origin>/api/...` with that header, and the curl Swagger shows is exactly what to paste. If
  Authorize is empty, a `requestInterceptor` rewrites the URL to `/api/proxy/...` so it runs with
  the logged-in session (and active `X-Client-ID` cookie), as the old page did.
- Add a short note at the top of the page linking to the token page ("Generate a token to use
  curl/Postman").

### Docs and release

- `docs/prod-upgrade/<version>.md`: migration, nginx config change on the prod host (the conf is
  deployed from the template; say exactly what changes), and that cti-api's public
  `/api/auth/login|logout|me` are now shadowed by web.
- Short section in an existing API/auth doc on PATs (format, read/full, expiry, revocation).
- `CHANGELOG.md` entry (Indonesian).
- This lands as the next release (0.8.22) with the full release checklist from `CLAUDE.md`; upgrade
  note `docs/prod-upgrade/0.8.22.md`. It must say: nginx is rebuilt by the deploy (compose service)
  or edited by hand (host nginx); and on rollback to 0.8.21 the new nginx stays, which is safe
  because the four web routes and `/api/*` on cti-api exist in both versions (PAT calls just 401).

## Left to the builder

- Swagger package choice (`swagger-ui-react` vs `swagger-ui-dist` loaded client-side) after checking
  React 19 / Next 16 compatibility and bundle size; must work offline (no CDN).
- Exact table/component layout of the token page, following existing admin views (`tokens-view.tsx`).
- Whether to fold the nginx `/api/v2/` block into `/api/`.
- Test layout: unit tests for the PAT auth branch (revoked, expired, deleted user, read-only on
  POST, live role change, force_pw_change, PAT refused on token endpoints), integration test with
  Postgres for the cascade, migration-vs-model test passes.

## Calls I made (not discussed, open to correction)

- Every user can create PATs; no new permission.
- Expiry required, 1-365 days, default 90; max 20 active per user.
- PATs cannot manage PATs, change password or log out.
- Admin password reset and own password change revoke the user's PATs; role/client changes do not
  (they apply live).
- "Read-only" is method-based (`GET`/`HEAD`). POST endpoints that only read (e.g. `/api/cve/*-lookup`,
  `/api/newsletter/preview`) need a full token; accepted. The builder greps GET handlers for writes
  and lists any found in the PR.
- `/api/auth/init` is blocked at nginx (404).
- Ships as release 0.8.22.
- Admins (`manage_users`) can see and revoke all PATs.
- Token page lives under the avatar menu.
