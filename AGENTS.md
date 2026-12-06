# AGENTS.md

## Repo state

- Implements the v1 scope in `PRD Gmail Webhook Backend.md` with TypeScript, Express, Postgres, Redis, and BullMQ. The PRD's "Open questions" remain product decisions; do not silently change scope.
- Runtime needs Postgres and Redis. `npm test` is hermetic (fakes, no services).
- The stack is now concrete, but there is no linter/formatter. `npm run check` is the gate.

## Commands

```bash
npm install
npm run migrate        # required before first run and after new migrations
npm run dev            # API + workers + scheduler
npm run dev:worker     # worker + scheduler only
npm run check          # typecheck + tests; use before handing off
npx vitest run tests/app.test.ts          # one file
npx vitest run -t "queues a sync"         # one test by name
npm run build          # emits CJS to dist/ (TypeScript 7, moduleResolution nodenext)
npm run migrate:prod   # compiled migration runner for the Docker image
docker compose -f docker-compose.prod.yml --profile tools run --rm migrate  # VPS schema
docker compose -f docker-compose.prod.yml up -d --build                     # VPS stack
```

`PROCESS_ROLE=all|api|worker` selects what the process starts. Both API and worker need DB/Redis/Google/Pub/Sub env; only the worker registers cron schedules.

Keep `vitest.config.mts` as `.mts`: the package is CommonJS, so a `.ts` config triggers Vite's ESM-in-CJS warning.

## Layout

- `src/app.ts` — HTTP routes, API-key auth, Pub/Sub decoding, OAuth callback.
- `src/workers/index.ts` — BullMQ workers and scheduler handlers.
- `src/services/sync.ts` — Gmail history sync, fallback resync, message/delivery persistence.
- `src/services/delivery.ts` — signed outbound POSTs, retries, manual retry, sweep.
- `src/services/discord.ts` — optional Discord channel notification per new message; enabled only when `DISCORD_BOT_TOKEN` and `DISCORD_CHANNEL_ID` are both set.
- `src/services/watch.ts` — Gmail watch renewal.
- `src/queues.ts` — queue names, job options, stable sync job id, cron registration.
- `src/security/` — OAuth state, API key, Pub/Sub OIDC verification, SSRF URL checks, HMAC signing.
- `migrations/001_init.sql` — schema; `src/scripts/migrate.ts` is the runner.
- `docker-compose.prod.yml`, `Caddyfile`, `.env.production.example` — VPS stack: Postgres, Redis, API, worker, Caddy TLS. Only Caddy publishes ports; the `migrate` service runs under the `tools` profile.
- `docker-compose.dokploy.yml` — Dokploy stack: no Caddy, no published ports or custom networks (Dokploy injects Traefik labels and its network), migrations on start. `api` exposes 3000 for the Dokploy domain mapping.
- `railpack.json` — Railpack/Railway build: pins Node 24 and starts with `npm run start:deploy` (migrate, then serve). Ignored by the Docker build.
- `tests/` — hermetic Vitest (supertest + fake DB/queues/Gmail for `app`, plus `sync`, `delivery`, `config`, `crypto`, `security`); keep it service-free.

## Invariants

- `POST /webhook/gmail` must ack `204` after queuing, within 2 seconds. Unknown mailboxes also ack `204`.
- Messages are unique on `(mailbox_id, gmail_message_id)`. Pub/Sub is at-least-once; forwarding is at-least-once too.
- One sync per mailbox at a time relies on the `sync:<mailboxId>` job id. Do not make it unique per push.
- Gmail history `404` means fallback resync from `last_synced_at`, not a permanent failure. The fallback reads the profile `historyId` before listing messages.
- Webhook signing is HMAC-SHA256 over `` `${timestamp}.${rawBody}` ``, header `x-webhook-signature: sha256=<hex>`. The secret is derived from `TOKEN_ENCRYPTION_KEY` + mailbox id.
- Target URLs must be public HTTPS; validate at set time and before every send, and never follow redirects.
- Refresh tokens are AES-256-GCM encrypted. Keep `TOKEN_ENCRYPTION_KEY` stable; rotating it breaks tokens and signing secrets.
- Prod compose derives `DATABASE_URL`, `REDIS_URL`, `GOOGLE_REDIRECT_URI`, and `PUBSUB_AUDIENCE` from `.env` values; edit `x-app-env`, not per-service copies. Migrations run as the one-shot `migrate` profile service, not on container start.
- Railpack/Railway boots run migrations on start (`start:deploy`), so `src/scripts/migrate.ts` holds a `pg_advisory_lock`; keep it safe for concurrent replicas. Railway prefers the Dockerfile until the builder is switched to Railpack.
- Dokploy boots also migrate on start (both `api` and `worker`), which the advisory lock makes safe. Dokploy writes the Environment tab to `.env` next to the compose file; the stack loads it with `env_file` and still derives the URLs from `DOMAIN`. Nothing in front of `/webhook/gmail` may challenge or intercept requests (Cloudflare Access, Bot Fight Mode, WAF challenges), or Pub/Sub never gets its `204`.
- Discord notifications use their own `discord` queue with job id `discord:<messageId>`, enqueued from sync for every newly inserted message (not tied to `deliveries`, so they work without a target URL). Enqueue failures are logged and never fail the sync. Always send `allowed_mentions: {parse: []}` and escape email text.
- Single owner via `DEFAULT_OWNER_ID`. No retention job; disconnect cascades messages/deliveries.
