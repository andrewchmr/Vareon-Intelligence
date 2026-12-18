# Personal Access Tokens + Swagger API Docs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Users generate `vrp_` personal access tokens in the web UI that act as them (live role, permissions, clients) on every `/api/*` endpoint, read-only or full; prod nginx forwards `/api/` to cti-api; `/api-docs` becomes a stock Swagger UI in its own tab.

**Architecture:** New `personal_access_tokens` table (cti-core). `get_current_user` gains a `vrp_` branch that loads the user from Postgres per request and builds the same `AuthedUser`, so all RBAC downstream is unchanged. New `personal_tokens` router for own/admin management. nginx gets `location /api/` with carve-outs for the web's own routes; Next gets a fallback rewrite for dev parity. Swagger UI (`swagger-ui-react`) renders on a standalone route outside the app shell.

**Tech Stack:** Python 3.12, FastAPI, SQLAlchemy 2 async, Alembic (hand-written), pytest + testcontainers; Next.js 16, React 19, `swagger-ui-react` 5.x (peer `react <20`, OK), TanStack Query, shadcn on Base UI.

**Spec:** `docs/superpowers/specs/2026-12-18-personal-access-tokens-design.md`

## Global Constraints

- Token format `vrp_` + `secrets.token_urlsafe(32)`; store only sha256 hex; `token_prefix` = first 12 chars; plaintext only in the create response; never in logs or audit.
- `access` ∈ `{"read", "full"}`; read allows only `GET`/`HEAD`, else `403 "Read-only token"`.
- `expires_in_days` 1-365, default 90, required (no null). Max 20 active (not revoked, not expired) per user → `409`.
- Invalid/revoked/expired/user-missing PAT → `401 "Invalid or expired token"` (same text as JWT path).
- PAT callers get `403 "Not allowed with a personal access token"` on: PAT management (own + admin), `POST /api/auth/change-password`, `POST /api/auth/logout`.
- Admin PAT endpoints use `require_permission("manage_users")`.
- Own password change and admin reset revoke all of that user's PATs; role/client changes do not.
- Audit actions `pat_create`, `pat_revoke`.
- nginx: `/api/` → cti-api; `/api/proxy/` and `^/api/auth/(login|logout|me)$` → web; `= /api/auth/init` → `return 404`.
- Comments/docstrings in Indonesian (match surroundings); docs under `docs/` in English; `CHANGELOG.md` in Indonesian.
- After any endpoint/schema change: `uv run python tools/export_openapi.py` and `cd apps/web && pnpm run gen:api`.
- Machine tokens (`vrn_`, `api_tokens`, `/admin/tokens` existing view, `/api/v2/*`, TAXII) are not modified.
- Release 0.8.22 following the release checklist in `CLAUDE.md`.

## Review Focus

1. User with zero `user_clients` rows using a PAT: expect the same fallback as login (`_user_client_ids` in `routers/auth.py`), not a 500 or empty list. Test in Task 2.
2. Role downgraded after the PAT was created: the next request must be judged by the new role (403 on a permission the old role had). Test in Task 2.
3. Copy-pasted token with surrounding whitespace / trailing newline in `Authorization`: strip it once; a `vrp_` token that does not match must give 401, never fall through to the JWT decoder's error. Test in Task 2.
4. Read-only PAT on a POST that only reads (`/api/cve/cisa-lookup`): 403 by design; documented, test in Task 2 pins it so nobody "fixes" it silently.
5. Swagger with Authorize empty in prod: requests must go through `/api/proxy` with the session and active client, not to `/api/...` unauthenticated (which would 401). Manual check in Task 6.

---

### Task 1: Model, migration, repository

**Files:**
- Modify: `packages/cti-core/src/cti_core/db/models/auth.py` (add `PersonalAccessToken` after `ApiToken`)
- Create: `alembic/versions/c4f1a9e2d7b3_personal_access_tokens.py` (`down_revision = "a7d3e1b5c9f2"`)
- Modify: `packages/cti-core/src/cti_core/db/repositories/auth.py` (add `AsyncPersonalTokenRepo`)
- Modify: `packages/cti-core/src/cti_core/db/models/__init__.py` if models are re-exported there
- Test: `tests/integration/test_auth_repositories.py`

**Interfaces:**
- Produces: `PersonalAccessToken` (table `personal_access_tokens`): `id` bigint PK; `user_id` FK `users.id` `ondelete="CASCADE"` indexed; `name` String(200); `token_prefix` String(12); `token_hash` CHAR(64) unique; `access` String(8) with `CheckConstraint("access IN ('read','full')", name="access")`; `created_at` server_default now; `expires_at` DateTime(tz) not null; `last_used_at`, `revoked_at` nullable; `revoked_by` String(200) nullable; relationship `user: Mapped[User]` (lazy `"joined"`).
- Produces `AsyncPersonalTokenRepo(session)`:
  - `create(*, user_id: int, name: str, token_prefix: str, token_hash: str, access: str, expires_at: datetime) -> PersonalAccessToken`
  - `get_by_hash(token_hash: str) -> PersonalAccessToken | None` (user + user.clients loaded)
  - `get(token_id: int) -> PersonalAccessToken | None`
  - `list_for_user(user_id: int) -> list[PersonalAccessToken]` (newest first)
  - `list_all() -> list[PersonalAccessToken]` (newest first, user loaded)
  - `count_active(user_id: int, now: datetime) -> int`
  - `revoke(token: PersonalAccessToken, *, by: str) -> PersonalAccessToken` (idempotent: keeps first `revoked_at`)
  - `revoke_all_for_user(user_id: int, *, by: str) -> int`
  - `touch(token_id: int, now: datetime) -> None`: single `UPDATE ... SET last_used_at=:now WHERE id=:id AND (last_used_at IS NULL OR last_used_at < :now - interval '60 seconds')`

- [ ] **Step 1: Write failing repo tests** in `tests/integration/test_auth_repositories.py`:
  `test_pat_create_and_get_by_hash` (row round-trips, `user.username` reachable without extra await),
  `test_pat_cascade_on_user_delete` (delete user row → `get_by_hash` returns None),
  `test_pat_count_active_ignores_revoked_and_expired` (3 rows: active, revoked, expired → 1),
  `test_pat_revoke_idempotent` (second revoke keeps first `revoked_at`),
  `test_pat_revoke_all_for_user` (returns 2, only that user's rows),
  `test_pat_touch_throttled` (touch at t, touch at t+30 s → unchanged; t+61 s → updated).
- [ ] **Step 2: Run** `uv run pytest tests/integration/test_auth_repositories.py -k pat -q` → FAIL (import error).
- [ ] **Step 3: Implement model, repo, migration** (migration creates table, index on `user_id`, unique on `token_hash`, check constraint; downgrade drops table).
- [ ] **Step 4: Run** `uv run pytest tests/integration/test_auth_repositories.py -k pat tests/integration/test_migrations_match_models.py -q` → PASS.
- [ ] **Step 5: Run** `uv run mypy packages/cti-core/src packages/cti-scraper/src` → no errors.
- [ ] **Step 6: Commit** `feat(core): tabel personal_access_tokens dan repositori`.

### Task 2: PAT authentication in `get_current_user`

**Files:**
- Create: `apps/api/src/cti_api/personal_tokens.py` (no import of `cti_api.deps`, to avoid a cycle)
- Modify: `apps/api/src/cti_api/deps.py`
- Test: `tests/unit/test_personal_tokens.py`, `tests/integration/test_personal_tokens_auth.py`

**Interfaces:**
- Consumes: `AsyncPersonalTokenRepo` (Task 1).
- Produces in `personal_tokens.py`: `PAT_PREFIX = "vrp_"`, `generate_pat() -> str`, `hash_pat(token: str) -> str` (sha256 hex), `pat_status(row, now) -> Literal["active","expired","revoked"]`, `READ_METHODS = frozenset({"GET", "HEAD"})`.
- Produces in `deps.py`: `AuthedUser` gains `via: NotRequired[Literal["jwt", "pat"]]` (JWT path sets `"jwt"`); new dependency `require_session_auth(user = Depends(get_current_user)) -> AuthedUser` raising 403 `"Not allowed with a personal access token"` when `user.get("via") == "pat"`; export it in `__all__`.
- `get_current_user` gains `session: AsyncSession = Depends(get_db)` and `_scheme = Depends(HTTPBearer(scheme_name="bearerAuth", auto_error=False, description="JWT from /api/auth/login or a personal access token vrp_..."))`.

PAT branch (token stripped; starts with `vrp_`): `get_by_hash`; 401 if None / revoked / `expires_at <= now`; read-only + method not in `READ_METHODS` → 403 `"Read-only token"`; `client_ids` via the same rule as `routers/auth.py::_user_client_ids` (move that helper to `deps.py` or `personal_tokens.py` and import it in `auth.py`); `force_pw_change` from the user row with the existing `_ALLOWED_WHILE_FORCED` check; `repo.touch(...)` then `await session.commit()` before returning. Redis is not consulted on this branch.

- [ ] **Step 1: Write failing unit tests** `tests/unit/test_personal_tokens.py`: `generate_pat()` starts with `"vrp_"` and is ≥ 40 chars; `hash_pat` is 64 hex and deterministic; `pat_status` returns `revoked` over `expired` when both apply.
- [ ] **Step 2: Write failing integration tests** `tests/integration/test_personal_tokens_auth.py` (seed a user + PAT via repo, call real endpoints through `api_client`):
  - `test_pat_full_reads_and_writes` (GET `/api/auth/me` 200 with the user's username; a POST the role allows → not 401/403)
  - `test_pat_read_only_blocks_post` → 403 `"Read-only token"`; and `POST /api/cve/cisa-lookup` with read PAT → 403 (Review Focus 4)
  - `test_pat_revoked_expired_unknown_401` (three cases, detail `"Invalid or expired token"`)
  - `test_pat_user_deleted_401` (delete user row)
  - `test_pat_role_change_applies_live` (analyst → endpoint needing `manage_users` 403; set role admin in DB; same token → 200) (Review Focus 2)
  - `test_pat_user_without_clients_falls_back` (Review Focus 1: `/api/auth/me` 200, `client_ids` matches login rule)
  - `test_pat_whitespace_and_garbage` (`"Bearer  vrp_x\n"` → 401, never 500) (Review Focus 3)
  - `test_pat_force_pw_change_restricted` (forced user: `/api/articles` 403 `"Password change required"`)
  - `test_jwt_path_unchanged` (existing `auth_header()` still 200 on `/api/auth/me`)
- [ ] **Step 3: Run** `uv run pytest tests/unit/test_personal_tokens.py tests/integration/test_personal_tokens_auth.py -q` → FAIL.
- [ ] **Step 4: Implement** `personal_tokens.py` and the `deps.py` changes.
- [ ] **Step 5: Run** the two test files plus `tests/unit/test_permission_deps.py tests/integration/test_auth_router_snapshot.py -q` → PASS (update the snapshot only if the sole diff is the new security scheme).
- [ ] **Step 6: Commit** `feat(api): autentikasi personal access token di get_current_user`.

### Task 3: PAT management endpoints, password revocation, API contract

**Files:**
- Create: `apps/api/src/cti_api/routers/personal_tokens.py`, `apps/api/src/cti_api/schemas/personal_token.py`
- Modify: `apps/api/src/cti_api/main.py` (include router), `apps/api/src/cti_api/routers/auth.py` (`change_password`, `reset_user_password`, `logout` use `require_session_auth`; both password paths call `revoke_all_for_user` before commit)
- Modify: `tests/unit/test_route_permissions.py` (`EXEMPT` entries for the three own-token routes: `"any signed-in user, own tokens, JWT only"`)
- Modify: `docs/openapi.json`, `apps/web/src/lib/api/schema.d.ts` (generated)
- Test: `tests/integration/test_personal_tokens_router.py`

**Interfaces:**
- Consumes: Task 1 repo, Task 2 `generate_pat`, `hash_pat`, `pat_status`, `require_session_auth`.
- Produces (schemas): `PersonalTokenCreate {name: str 1-200 stripped, access: Literal["read","full"], expires_in_days: int = 90 (1..365)}`; `PersonalTokenOut {id, name, token_prefix, access, created_at, expires_at, last_used_at, revoked_at, status}`; `PersonalTokenCreated(PersonalTokenOut) + token: str`; `AdminPersonalTokenOut(PersonalTokenOut) + username: str, revoked_by: str | None`.
- Produces (routes):
  - `GET /api/auth/tokens` → `list[PersonalTokenOut]` (own)
  - `POST /api/auth/tokens` → 201 `PersonalTokenCreated`; 409 `"Token limit reached (20 active)"`
  - `DELETE /api/auth/tokens/{token_id}` → `PersonalTokenOut`; 404 if not own
  - `GET /api/admin/personal-tokens` → `list[AdminPersonalTokenOut]` (`manage_users`)
  - `DELETE /api/admin/personal-tokens/{token_id}` → `AdminPersonalTokenOut` (`manage_users`; reuse `_forbid_admin_touching_superadmin` semantics: a non-superadmin cannot revoke a superadmin's token → 403)
  - Own routes depend on `require_session_auth`; admin routes on `require_permission("manage_users")` and also reject PAT callers.

- [ ] **Step 1: Write failing tests** `tests/integration/test_personal_tokens_router.py`:
  `test_create_returns_token_once` (prefix `vrp_`, value absent from list), `test_create_defaults_90_days_read_required_field` (missing `access` → 422), `test_expires_bounds` (0 and 366 → 422), `test_limit_20_active` (21st → 409; revoking one frees a slot), `test_revoke_own_only` (other user's id → 404), `test_pat_cannot_manage_tokens` (PAT on GET/POST/DELETE own and admin → 403 detail), `test_pat_cannot_change_password_or_logout`, `test_change_password_revokes_pats`, `test_admin_reset_revokes_pats`, `test_admin_list_and_revoke` (`manage_users`), `test_admin_cannot_revoke_superadmin_token`, `test_audit_has_no_token_value` (audit rows `pat_create`/`pat_revoke`, serialized detail does not contain the token).
- [ ] **Step 2: Run** `uv run pytest tests/integration/test_personal_tokens_router.py tests/unit/test_route_permissions.py -q` → FAIL.
- [ ] **Step 3: Implement** schemas, router, `auth.py` changes, `EXEMPT` entries.
- [ ] **Step 4: Run** the same tests plus `tests/integration/test_api_tokens_router.py tests/integration/test_auth_router_snapshot.py -q` → PASS.
- [ ] **Step 5: Regenerate contract:** `uv run python tools/export_openapi.py && (cd apps/web && pnpm run gen:api)`; `git diff --stat docs/openapi.json apps/web/src/lib/api/schema.d.ts` shows changes.
- [ ] **Step 6: Run** `uv run ruff check . && uv run ruff format --check .` → clean.
- [ ] **Step 7: Commit** `feat(api): endpoint kelola personal access token dan pencabutan saat ganti password`.

### Task 4: Routing (nginx + Next fallback rewrite)

**Files:**
- Modify: `docker/nginx/templates/cti.conf.template`, `docker/ops/nginx-cti.conf.example`
- Modify: `tests/unit/test_nginx_template.py`
- Modify: `apps/web/next.config.ts`

**Interfaces:**
- Produces: public `https://<host>/api/<path>` reaches cti-api; web keeps `/api/proxy/*` and `/api/auth/{login,logout,me}`.

- [ ] **Step 1: Update tests** in `test_nginx_template.py`: rename to `test_nginx_api_routing`; assert `to_api == {"/taxii2/", "/api/v2/", "/api/"}` (or without `/api/v2/` if folded); assert `"/api/proxy/"` and `"~ ^/api/auth/(login|logout|me)$"` bodies contain `http://web:3000`; assert `"= /api/auth/init"` body contains `return 404`; extend the forwarded-headers test loop to `/api/`. Note `_locations()` regex captures the location path token only up to whitespace: extend it to capture modifiers (`=`, `~`) plus path, e.g. `location\s+((?:[=~]\s+)?[^\s{]+)`.
- [ ] **Step 2: Run** `uv run pytest tests/unit/test_nginx_template.py -q` → FAIL.
- [ ] **Step 3: Implement** the four location blocks in the template (same proxy headers/timeouts as `/api/v2/`; web blocks copy `location /`), rewrite the header comment (Indonesian) to describe the new rule and why `/api/auth/init` is blocked; mirror in `nginx-cti.conf.example` (host nginx uses upstream ports, keep its style).
- [ ] **Step 4: Run** `uv run pytest tests/unit/test_nginx_template.py -q` → PASS. If Docker is available: `docker compose build nginx` then `docker compose run --rm --no-deps nginx nginx -t` → "syntax is ok"; otherwise record it as unverified in the PR.
- [ ] **Step 5: Add** to `next.config.ts` `async rewrites() { return { beforeFiles: [], afterFiles: [], fallback: [{ source: "/api/:path*", destination: \`${process.env.API_BASE_URL ?? "http://localhost:8000"}/api/:path*\` }] }; }` with an Indonesian comment (dev parity; prod nginx answers first).
- [ ] **Step 6: Verify dev:** API on :8000, `pnpm dev`, then `curl -s -o /dev/null -w '%{http_code}' http://localhost:3000/api/health` → 200 and `curl -s -X POST http://localhost:3000/api/auth/login ...` still served by the Next route (sets `cti_session` cookie).
- [ ] **Step 7: Commit** `feat(nginx): teruskan /api/ ke cti-api kecuali route milik web`.

### Task 5: Web token page (own) and admin section

**Files:**
- Create: `apps/web/src/app/(app)/account/tokens/page.tsx`, `apps/web/src/components/account/personal-tokens-view.tsx`, `apps/web/src/components/account/create-token-dialog.tsx`, `apps/web/src/components/account/token-hooks.ts`
- Create: `apps/web/src/components/admin/personal-tokens-section.tsx`
- Modify: `apps/web/src/app/(app)/admin/tokens/page.tsx` (render the section below `TokensView`), `apps/web/src/components/app-shell/avatar-menu.tsx` (item "Personal access tokens" → `/account/tokens`)

**Interfaces:**
- Consumes: generated types `components["schemas"]["PersonalTokenOut" | "PersonalTokenCreated" | "AdminPersonalTokenOut"]`; `api` client from `@/lib/api/client`; `unwrap`, `noClientRetry` from `@/lib/scrapers/queries`; `adminErrorMessage` from `components/admin/hooks.ts`.
- Produces: `usePersonalTokens()`, `useCreatePersonalToken()`, `useRevokePersonalToken()`, `useAdminPersonalTokens(enabled)`, `useAdminRevokePersonalToken()` (query keys `["account","tokens"]`, `["admin","personal-tokens"]`).

UI follows `components/admin/tokens-view.tsx` (table + dialog + one-time value reveal). Table columns: Name, Prefix, Access, Created, Expires, Last used, Status, Revoke. Dialog: Name, Access (Read-only / Full, default Read-only), Expiry select 30/90/180/365 (default 90). After create: value with copy button, warning "shown only once", and a curl sample `curl -H "Authorization: Bearer <token>" ${window.location.origin}/api/auth/me`. Admin section adds a Username column, hidden unless the user has `manage_users` (`useAuth()` permissions). Base UI rules from `apps/web/CLAUDE.md` apply (`SelectItem` child a single string, `render=` not `asChild`).

- [ ] **Step 1: Implement** hooks, view, dialog, admin section, menu item, page (metadata title `"Personal access tokens"`).
- [ ] **Step 2: Run** `cd apps/web && pnpm lint && pnpm exec next typegen && pnpm exec tsc --noEmit` → clean.
- [ ] **Step 3: Verify in the browser** (`pnpm dev` + API): create read token, see it once, copy; the curl from the dialog against `http://localhost:3000` returns 200; revoke → curl 401; admin section lists it with username.
- [ ] **Step 4: Commit** `feat(web): halaman personal access token dan daftar admin`.

### Task 6: Swagger API docs page in its own tab

**Files:**
- Delete: `apps/web/src/app/(app)/api-docs/` (page + layout), `apps/web/src/components/api-docs/` (3 files), `apps/web/src/lib/api-docs/` (if only used there; check with grep)
- Create: `apps/web/src/app/api-docs/page.tsx` (server), `apps/web/src/app/api-docs/swagger-view.tsx` (client)
- Modify: `apps/web/package.json` + lockfile (`pnpm add swagger-ui-react` and `pnpm add -D @types/swagger-ui-react`), `apps/web/src/components/app-shell/nav-items.ts` (`NavItem` gains `external?: boolean`; API docs item `external: true`), `masthead.tsx` and `mobile-nav.tsx` (external → `target="_blank" rel="noopener noreferrer"`)

**Interfaces:**
- Consumes: `getSessionToken()` from `@/lib/auth/session`; the client-id reader used by `proxyFetch` in `@/lib/api/client` / `@/lib/auth/client-id`.

`page.tsx`: `export const metadata = { title: "API docs" }`; no session → `redirect("/login")` (same redirect convention as `src/proxy.ts`); renders `<SwaggerView />` full-width with only a thin note bar linking to `/account/tokens` ("Generate a personal access token to use curl/Postman"). `swagger-view.tsx`: `"use client"`, `dynamic(() => import("swagger-ui-react"), { ssr: false })`, `import "swagger-ui-react/swagger-ui.css"`; fetch `/api/proxy/openapi.json`, set `spec.servers = [{ url: window.location.origin }]`, pass as `spec`; `persistAuthorization={false}`; `tryItOutEnabled`; `requestInterceptor`: when the request has no `Authorization` header and is not the spec fetch, rewrite `url` to `${origin}/api/proxy${pathname}${search}` and set `X-Client-ID` from the active-client cookie; otherwise leave it untouched. No app theme classes inside the Swagger container.

- [ ] **Step 1: Implement** the above; remove the old page/components; `grep -rn "api-docs" apps/web/src` shows only the new route and the nav item.
- [ ] **Step 2: Run** `cd apps/web && pnpm lint && pnpm exec next typegen && pnpm exec tsc --noEmit && pnpm build` → clean (watch bundle-size warnings; acceptable).
- [ ] **Step 3: Verify in the browser:** nav "API docs" opens a new tab; logged-out visit redirects to `/login`; page looks like stock Swagger (Authorize button, tags, Try it out/Execute/Clear, Curl, Request URL, Server response); with Authorize empty, `GET /api/articles` → 200 via proxy (Review Focus 5); with a read PAT in Authorize, same call → 200 and the Curl block shows `http://localhost:3000/api/articles` + `Authorization: Bearer vrp_...`; POST with the read PAT → 403 `"Read-only token"`; reload → Authorize is empty again.
- [ ] **Step 4: Commit** `feat(web): API docs jadi Swagger UI standar di tab baru`.

### Task 7: Docs and release 0.8.22

**Files:**
- Modify: `docs/ARCHITECTURE.md` (auth section: PAT path next to the machine-token paragraph near line 539; nginx routing), `docs/CI_CD.md` only if it describes nginx routes
- Create: `docs/prod-upgrade/0.8.22.md`
- Modify: `CHANGELOG.md` (`## [0.8.22] - 2026-12-18`, Indonesian), version bump everywhere `CLAUDE.md` lists (root + every package `pyproject.toml`, each `__version__`, `apps/web/package.json`, `uv.lock`, `docs/openapi.json`, health snapshot) — find them with `git grep -n "0\.8\.21"` and review each hit

- [ ] **Step 1: Write** the upgrade note: migration `c4f1a9e2d7b3`; no new `.env` keys; nginx: compose `nginx` service is rebuilt by deploy, host-nginx users must apply the `nginx-cti.conf.example` change by hand; cti-api's public `/api/auth/login|logout|me` are now served by web (same behaviour for browsers), `/api/auth/init` returns 404 publicly; rollback to 0.8.21 is safe (new nginx + old images: `/api/*` reaches old cti-api, PAT calls 401; the PAT table stays, downgrade migration optional).
- [ ] **Step 2: Bump versions**, regenerate `docs/openapi.json` and `schema.d.ts`, `uv lock`, update the health snapshot (`--snapshot-update` on the owning test).
- [ ] **Step 3: Run** the fast suite `uv run pytest tests/unit tests/contract packages -q`, then `uv run pytest tests/integration -q` (Docker, ~7 min), `uv run ruff check . && uv run ruff format --check .`, `uv run mypy packages/cti-core/src packages/cti-scraper/src`, and the web CI trio → all green.
- [ ] **Step 4: Commit** `chore(release): 0.8.22`.
