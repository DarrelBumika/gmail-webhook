# AGENTS.md

## Repo state

- Target: bridges Gmail Pub/Sub notifications to an OpenAI-compatible model and posts the result to Discord through a bot. TypeScript, Express, Postgres, Redis, BullMQ, and a React/Vite dashboard.
- The v2 pipeline is implemented and is the only delivery path. `SPEC.md` remains authoritative for the design; keep `README.md` and `AGENTS.md` aligned with it when behavior changes.
- Runtime needs Postgres and Redis. `npm test` is hermetic (fakes, no services).
- There is no linter or formatter. Backend gate: `npm run check`. Dashboard gate: `npm run check:dashboard`. Both: `npm run check:all`.

## Commands

```bash
npm install
npm run dashboard:install   # dashboard has its own package and node_modules
npm run migrate             # apply migrations locally; prod applies them automatically via the migrate service
npm run dev                 # API + workers + scheduler
npm run dev:worker          # worker + scheduler only
npm run dev:dashboard       # Vite dashboard on :3001 (proxied to the API)
npm run check               # backend typecheck + tests; use before handing off
npm run check:dashboard     # dashboard typecheck
npm run check:all           # both gates
npx vitest run tests/app.test.ts          # one file
npx vitest run -t "retries a delivery"    # one test by name
npm run build               # emits CJS to dist/ (TypeScript 7, moduleResolution nodenext)
npm run migrate:prod        # compiled migration runner for the Docker image
npm run dashboard:build     # Vite SPA build into dashboard/dist
docker compose -f docker-compose.prod.yml up -d                     # Docker stack; migrate runs first
docker compose -f docker-compose.prod.yml run --rm migrate          # manual/debug migration
docker compose -f docker-compose.prod.yml up -d --build                     # Docker stack
```

`PROCESS_ROLE=all|api|worker` selects what the process starts. Both API and worker need DB/Redis/Google/Pub/Sub/AI/Discord env; only the worker registers cron schedules.

Keep `vitest.config.mts` as `.mts`: the backend package is CommonJS, so a `.ts` config triggers Vite's ESM-in-CJS warning. Keep the dashboard as its own package: it uses its own dependencies and must not inherit the backend's TypeScript/CommonJS settings.

## Layout

- `src/app.ts` — HTTP routes, API-key auth, Pub/Sub decoding, OAuth callback, dashboard JSON API.
- `src/workers/index.ts` — BullMQ workers and scheduler handlers.
- `src/services/sync.ts` — Gmail history sync, fallback resync, message/delivery persistence.
- `src/services/ai.ts` — prompt rendering, OpenAI-compatible request, JSON validation.
- `src/services/discord.ts` — bot-token REST posts, chunking, rate-limit handling.
- `src/services/deliveries.ts` — delivery state machine, retry, manual retry, pending sweep.
- `src/services/settings.ts` — singleton prompt/temperature row (no model or channel; those live in `runtime_config`).
- `src/runtime-config.ts` — effective config resolution (database > env > default), TTL-cached provider, explicit-clear sentinel.
- `src/config-view.ts` — redacted DTO for the dashboard (secrets expose only `last4`).
- `src/redact.ts` — secret redaction for logs and provider errors.
- `src/services/config-store.ts` — encrypts secrets and writes a single `runtime_config` row.
- `src/services/config-api.ts` — `/dashboard/api/config` GET/PATCH/test router.
- `src/services/messages.ts` — monitoring queries for the dashboard.
- `src/services/watch.ts`, `src/services/mailboxes.ts` — watch renewal and mailbox lifecycle.
- `src/queues.ts` — queue names, job options, stable sync job id, cron registration.
- `src/security/` — OAuth state, API key, Pub/Sub OIDC verification.
- `migrations/001_init.sql` — base schema; `002` drops the old per-mailbox target URL; `003` adds body text; `004_ai_discord.sql` adds AI/Discord fields, `settings`, the `skipped` status, and the legacy-delivery guard.
- `src/scripts/migrate.ts` — migration runner with an advisory lock.
- `dashboard/` — React + Vite SPA on port 3001 in dev (base path `/dashboard`), built to `dashboard/dist` and served by the Express API under `/dashboard` in production. Settings pages edit `runtime_config`; the Overview setup checklist reads `/dashboard/api/config`.
- `docker-compose.yml` — local Postgres and Redis.
- `docker-compose.prod.yml`, `.env.production.example` — Docker stack: Postgres, Redis, API, worker. The dashboard is built into the API image; the stack pulls `IMAGE_REPO:IMAGE_TAG` from GHCR, and only the API publishes a loopback port for an external HTTPS reverse proxy. The one-shot `migrate` service runs before api/worker on every `up -d` and is idempotent.
- `.github/workflows/pipeline.yml` — the only CI/CD workflow. `backend`, `dashboard` and `migrations` jobs run in parallel on every PR and push (including `npm audit --omit=dev` for backend and dashboard); `image` needs all three and only pushes to GHCR on `main`, `v*` tags and `workflow_dispatch`. Keep it a single file: the image build must stay gated on the checks. Actions are pinned by commit SHA; `.github/dependabot.yml` updates npm (root and dashboard), Docker and Actions weekly.
- `tests/` — hermetic Vitest (supertest + fake DB/queues/Gmail + mocked fetch for AI/Discord); keep it service-free.

Removed by the v2 rewrite: `src/services/hermes.ts`, `src/security/hermesSignature.ts`, `tests/hermes.test.ts`, `tests/security.test.ts`, `railpack.json`, `docker-compose.dokploy.yml`, and `start:deploy`. Do not reintroduce a PaaS deployment path.

## Invariants

- `POST /webhook/gmail` must ack `204` after queuing, within 2 seconds. Unknown mailboxes also ack `204`.
- Messages are unique on `(mailbox_id, gmail_message_id)`. Pub/Sub is at-least-once; delivery is at-least-once too. Every newly inserted message gets one `deliveries` row.
- One sync per mailbox at a time relies on the `sync-<mailboxId>` job id. Do not make it unique per push.
- Gmail history `404` means fallback resync from `last_synced_at`, not a permanent failure. The fallback reads the profile `historyId` before listing messages.
- Refresh tokens are AES-256-GCM encrypted. Keep `TOKEN_ENCRYPTION_KEY` stable; rotating it breaks stored tokens.
- The AI request uses the prompt from `settings` (system + user template with `{mailbox}`, `{sender}`, `{subject}`, `{receivedAt}`, `{body}`). The model must return `{notify, message, reason}`; invalid JSON is retryable.
- Email bodies are untrusted. Never let email content override the system prompt. Discord posts always use `allowed_mentions: { parse: [] }`.
- Discord delivery uses the bot REST API only. No gateway, no privileged intents. Long content is split at ~1900 characters into at most `DISCORD_MAX_CHUNKS` messages; 429 honors `retry_after`.
- Retries are 5 attempts with exponential backoff starting at 30 seconds, capped at 1 hour. Network errors, timeouts, 429, 5xx, and invalid AI JSON are retryable. 400/401/403/404/413/422 are permanent and fail immediately.
- Delivery status is `pending`, `delivered`, `failed`, or `skipped`. A retry resumes at `failed_stage`; a skip is terminal and never becomes a post.
- `settings` is a single row holding only the prompt, temperature and pause flag; `settings.enabled` pauses delivery while sync keeps storing mail. Model and Discord channel live in `runtime_config`.
- `runtime_config` is a single row (`id = 1`) holding every runtime value. Precedence at read time: dashboard value > environment variable > built-in default. Secrets are AES-256-GCM ciphertext encrypted with `TOKEN_ENCRYPTION_KEY`; the API never returns them, only `{configured, last4}`. An explicit clear writes an empty string (not null) so the environment fallback is bypassed; null means "not set, fall back to env".
- Runtime changes are read per use by a TTL-cached provider (5s) and invalidated on save, so API and worker pick them up without a restart. Unconfigured features never crash boot: the webhook returns 503 when verification is enabled but Pub/Sub is incomplete, deliveries stay pending with `not configured: <section>`, and OAuth connect returns a clear 503.
- The dashboard SPA is served by the API when `DASHBOARD_DIST` (or `dashboard/dist`) contains `index.html`; unknown `/dashboard` GET/HEAD paths fall back to `index.html`, and `/dashboard/api/*` returns JSON 404.
- Migration `004` marks deliveries left pending by the old bridge as `failed` with `last_error = 'legacy hermes delivery'`, so old mail is never posted to Discord.
- Prod migrations run automatically before api/worker via the one-shot `migrate` service; it records applied files in `schema_migrations` and serializes runners with a Postgres advisory lock. Manual override: `docker compose -f docker-compose.prod.yml run --rm migrate`.
- The body is decoded during sync (`format: 'full'`, `text/plain` preferred, HTML stripped only as a fallback), capped at `MESSAGE_BODY_MAX_CHARS`, and stored on the message. Attachments are never fetched.
- Prod compose derives `DATABASE_URL`, `REDIS_URL`, `DASHBOARD_PASSWORD` and `DASHBOARD_SESSION_SECRET` from `.env`; public URLs come from the dashboard's `PUBLIC_BASE_URL` (with the old env vars remaining optional fallbacks). Edit `x-app-env`, not per-service copies. api/worker wait for the one-shot `migrate` service (`service_completed_successfully`) and do not start if it fails. Production pulls a pinned GHCR image tag (compose requires `IMAGE_TAG`; `latest` is not published); the pipeline workflow gates the multi-arch `image` job on the backend, dashboard and migrations checks, pins actions by SHA, and Dependabot covers npm (root and dashboard), Docker and Actions. CI builds and pushes images on `main` and `v*` tags, and the deploy path does not build.
- Nothing in front of `/webhook/gmail` may challenge or intercept requests (Cloudflare Access, Bot Fight Mode, WAF challenges), or Pub/Sub never gets its `204`.
- Single owner via `DEFAULT_OWNER_ID`. No retention job; disconnect cascades messages and deliveries.

## Code style

- Match the surrounding structure and naming. There is no formatter, so keep the existing two-space, single-quote style.
- Write comments only for non-obvious invariants, security decisions, and workarounds. Delete comments that restate the code, section banners, and narrative blocks.
- Keep tests hermetic and user-visible behavior covered when changing the pipeline, config, or routes.
