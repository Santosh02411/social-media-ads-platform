# Development guide

## Daily commands

From the repo root: `npm run dev` (whole app in sandbox mode), `npm run check`, `npm run test:integration`, `npm run test:browser`, `npm run test:all`. Inside `backend/`:

| Command | What it does |
| --- | --- |
| `npm run dev` | Worker + local D1/KV/R2/Queue with wrangler |
| `npm run mock:platforms` | Local stand-in for Meta, Google, TikTok and the Claude API |
| `npm run check` | ESLint + Prettier check + strict `tsc` (src and tests) + unit tests. Run before every commit |
| `npm run format` | Prettier, write mode |
| `npm run test:unit` | Vitest, no servers needed (about 3 seconds) |
| `npm run test:integration` | Starts the mock and the real Worker, runs both integration suites, each on a fresh database |
| `npm run test:all` | `check` + `test:integration` (what CI runs) |

Inside `frontend/`: `npm run check` (ESLint via `next lint`, Prettier, `tsc`), `npm run build`, `npm run test:e2e` (the browser suite).

CI (`.github/workflows/ci.yml`) runs four jobs: backend checks, backend integration, frontend checks + build, and the browser suite (Playwright installs its own Chromium).

## Test layers

1. **Unit** (`tests/unit`, Vitest). Pure logic and anything that can run in plain Node: encryption, schemas, list-query helpers, the HTTP client, **all four adapters with a faked `fetch`** (including resume after a failure and error classification), OAuth URL building and token exchange, signed media URLs, and the **real middleware stack** (auth, CSRF, rate limit, validation, error handler) mounted in a Hono app with an in-memory KV.
2. **Integration** (`tests/security-smoke.mjs`, `tests/phase2-e2e.mjs`). Real Worker, real D1/KV/R2/Queue (miniflare), mock platforms and a mock e-mail provider. Covers what units cannot: SQL, the queue consumer, the cron trigger (`wrangler dev --test-scheduled`), cookies and CORS over real HTTP, publish -> retry -> activate -> sync metrics, e-mailed links, account deletion down to the R2 object.
3. **Browser** (`frontend/e2e/app.spec.ts`, Playwright). One continuous journey in real Chromium against the production build of the web app, the real Worker and the mock platforms: sign-up validation, sign-in, the e-mailed confirmation link, one-click OAuth for three providers plus manual connect (including a rejected token), media upload with previews, AI copy, publishing through the queue, activate/pause, real dashboard numbers, server-side paging/search/filter/sort, a campaign's own page (results, CSV, editing with the "live ads are not changed" warning), account settings (profile, password change, sessions), password reset by e-mailed link, sign out everywhere, account deletion, in-page dialogs (Escape, Cancel, focus return), the mobile layout (no sideways scrolling), an **axe WCAG A/AA audit of every page**, sign-out, and a final check that the whole session produced **no uncaught errors or console errors**. It runs under the production Content-Security-Policy, so a violation would fail it. `SCREENSHOTS=1 npm run test:e2e` refreshes `docs/screenshots`. In the sandbox the "email provider" is the mock server: everything the app sends is readable at <http://localhost:9100/inbox> (and at `/__state` for tests), which is how the journey follows the confirmation and reset links. In a container without Playwright's download CDN, set `CHROMIUM_PATH` to any Chromium.
4. **Not covered:** live Meta/Google/TikTok/Claude APIs. See `INTEGRATIONS.md`.

The browser suite found bugs that type-checks, unit tests and API tests could not: file uploads that never worked from a real page (a global JSON `Content-Type`), previews blocked by a `Cross-Origin-Resource-Policy` header, a retry that created a duplicate platform row, Activate/Pause that appeared to do nothing, and drafts that looked "busy" so their buttons were disabled.

Tests were mutation-checked: deliberately removing the JWT expiry check, the AAD binding on encryption, the sort whitelist, the resume state, the production override guard and the CSRF guard each makes a test fail.

## Conventions

**Errors: throw, don't catch.** Handlers never build error responses by hand. They `throw notFound('Campaign')`, `badRequest(...)`, `conflict(...)`, `tooManyRequests()` (see `utils/errors.ts`), or let a `PlatformError` bubble up. `app.onError` (`middleware/errorHandler.ts`) is the single place that turns them into `{ error, code?, details? }` with the right status, and hides internals in production. The only deliberate try/catch blocks are where a failure is a normal answer: `/platforms/:id/test`, the OAuth callback (it must redirect back to the app), and the AI route (translating `AiError`).

**Validation: Zod at the edge.** Routes use `validateJson(schema)` and read the clean body with `bodyOf(c, schema)`. Unknown fields are stripped, so clients cannot mass-assign `status`, `user_id` and similar.

**Ownership: 404, never 403.** `loadOwned(c)` returns the record only if it belongs to the signed-in user; "missing" and "someone else's" look identical.

**Lists: paginate, sort and filter on the server.** `utils/query.ts` provides `parseListQuery` (limit 1..100, offset, `sort` restricted to a whitelist that maps to SQL columns, so `ORDER BY` never contains user text), `Where` (parameterised filters), `likePattern` (escapes `%` and `_`) and `paginationOf`. List endpoints return `{ <items>, pagination: { limit, offset, total, hasMore } }`.

| Endpoint | Sort | Filters |
| --- | --- | --- |
| `GET /api/campaigns` | `created_at`, `updated_at`, `title`, `budget`, `status` | `status` (comma list), `q`, `platform`, `objective` |
| `GET /api/media` | `created_at`, `size`, `original_name` | `type`, `q` |
| `GET /api/status/jobs` | `created_at`, `updated_at`, `status` | `status`, `action`, `campaignId` |
| `GET /api/status/logs` | `created_at`, `level` | `level`, `campaignId`, `platformId`, `since`, `until`, `q` |

All accept `limit`, `offset` and `order=asc|desc`. Offset paging is simple and fine at this scale; switch to cursor paging if a table grows to millions of rows.

**Types.** `strict: true`. Cloudflare bindings and secrets are in `Env` (`src/types.ts`), request-scoped values in `Variables`. Third-party JSON is typed `ApiJson` (one documented `any`); read fields that matter through explicit interfaces.

## Frontend conventions

- **Data: TanStack Query, all in `src/lib/hooks.ts`.** Pages never call `fetch`/`axios` directly for reads. Each hook owns its cache key; mutations invalidate by prefix (`keys.campaigns`, `keys.platforms`, ...). Lists use `staleTime: 0` so they always revalidate when opened (they still render instantly from cache) and poll every 2.5 s only while something is publishing or switching on/off.
- **One place for API errors.** The axios interceptor in `src/lib/api.ts` shows the toast; pages do not `try/catch` just to log. A 401 on a data call sends the user to `/login`.
- **One auth guard.** `DashboardLayout` asks `/api/auth/me` (the session cookie is httpOnly, so the browser cannot tell by itself). Next.js `middleware.ts` is deliberately not used: in production the cookie belongs to the API host, which middleware on the web host cannot read.
- **Dialogs, not `confirm()`/`prompt()`.** `useConfirm()` / `usePrompt()` (`components/ConfirmProvider.tsx`) are accessible in-page dialogs: focus starts on the safe choice, Escape cancels, focus returns to where the user was.
- **One form for create and edit.** `components/CampaignForm.tsx` serves both pages (edit mode locks the platforms and can clear dates). KPI cards and charts live in `components/PerformanceCharts.tsx`, shared by the dashboard and a campaign's page, so the two can never disagree.
- **States.** Every list has a skeleton while loading, an `ErrorState` with a retry button, and an `EmptyState`. `app/error.tsx`, `global-error.tsx` and `not-found.tsx` catch the rest.
- **Forms** with react-hook-form + zod mirror the API's rules (e.g. the password policy) so mistakes are caught before a request.
- **Accessibility** is enforced by the axe audit in the browser suite (WCAG 2.1 A/AA, serious and critical findings fail).
- **No third-party requests at build or run time**: fonts are the system stack, and the CSP only allows the app's own origin and its API.

## Adding a platform adapter

1. Extend `BaseAdapter` (`src/adapters/`): `validateCredentials`, `listAccounts`, `publishAd`, `setStatus`, `getInsights`.
2. Make `publishAd` resumable: skip steps already in `state`, call `saveState(state)` after each created object.
3. Classify errors into `PlatformError` (`retryable`, `code`) so the worker retries only what is worth retrying.
4. Register it in `AdapterFactory.ts`, add the type to `PLATFORM_TYPES` and a credentials schema in `validation/schemas.ts`.
5. Add unit tests with a faked `fetch` and extend `scripts/mock-platforms.mjs`.
