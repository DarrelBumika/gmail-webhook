# SPEC: Gmail → AI → Discord

Dec 10, 2026

## 1. Overview

This service receives Gmail change notifications through Google Pub/Sub, fetches each new inbox message, sends it to an OpenAI-compatible model using a prompt managed in the dashboard, and posts the model's result to a Discord channel through a bot.

The AI decides whether a message is worth a notification and writes the Discord message. The service does not forward mail to an external agent.

**Problem:** Gmail cannot call an arbitrary webhook, polling adds latency and wasted requests, and notification rules that live in code are hard to change. A managed prompt plus a dashboard makes the behavior editable at runtime.

## 2. Goals

| Goal | Target |
| --- | --- |
| Fast acknowledgement | Pub/Sub receives `204` within 2 seconds |
| Fast processing | 95% of new messages stored within 30 seconds |
| Fast delivery | 95% delivered within 60 seconds when the AI provider responds in under 30 seconds |
| No lost messages | Every message recovered by the 15-minute fallback sync |
| No duplicates | One stored row per `(mailbox_id, gmail_message_id)` |
| Clear outcomes | Every message ends as `delivered`, `skipped`, or `failed`, visible in Activity |
| Continuous watch | Zero expired watches on active mailboxes |
| Operable | Prompt, channel, pause, and retries managed from the dashboard |

## 3. Users and scope

Primary user: a single operator connecting their own Gmail inbox and Discord server.

| In scope | Out of scope |
| --- | --- |
| Google OAuth with read-only Gmail access | Sending, replying, deleting, or labeling mail |
| Inbox new-message events | Attachment download or storage |
| Sender, subject, timestamp, snippet, readable body | Raw MIME forwarding |
| OpenAI-compatible analysis with a managed prompt | Interactive Discord bot, slash commands, DMs |
| Discord delivery through a bot token | Per-mailbox Discord channels |
| React/Vite dashboard for prompt, monitoring, mailboxes, Discord | Multi-user accounts or roles |
| Local and Docker deployment | Railway, Dokploy, Railpack, or other PaaS paths |

The deployment is single-owner via `DEFAULT_OWNER_ID`.

## 4. Architecture

```
Gmail → Pub/Sub push → Express API → BullMQ sync queue
                                  → sync worker → Postgres (messages + deliveries)
                                  → BullMQ delivery queue
                                       → AI stage (OpenAI-compatible)
                                       → Discord stage (bot REST)
                                       → delivery status

React/Vite dashboard → same-origin Express API (session cookie) → Postgres / BullMQ / Discord / AI
```

Components:

| Component | Responsibility |
| --- | --- |
| Express API | Pub/Sub verification, OAuth, webhook ack, JSON API for the dashboard |
| Sync worker | Gmail history/fallback sync, body extraction, message and delivery persistence |
| Delivery worker | AI analysis, skip decision, Discord post, retries, sweep |
| Scheduler | Watch renewal, fallback sync, pending-delivery sweep, retention purge |
| React/Vite dashboard | Session login, prompt editing, monitoring, mailbox and Discord management |
| Postgres | Mailboxes, messages, deliveries, settings |
| Redis/BullMQ | Durable jobs and concurrency control |

## 5. Components and layout

| Path | Contents |
| --- | --- |
| `src/app.ts` | HTTP routes, API-key auth, Pub/Sub decoding, OAuth callback, dashboard JSON API |
| `src/workers/index.ts` | Sync, delivery, and scheduler workers |
| `src/services/sync.ts` | Gmail history sync, fallback resync, persistence |
| `src/services/ai.ts` | Prompt rendering, OpenAI-compatible request, JSON validation |
| `src/services/discord.ts` | Bot-token REST delivery, chunking, rate-limit handling |
| `src/services/deliveries.ts` | Pipeline state machine, retry, manual retry, sweep |
| `src/services/ai-budget.ts` | Redis daily AI call budget (UTC day counter) |
| `src/services/retention.ts` | Age-based purge of messages and cascaded deliveries |
| `src/services/settings.ts` | Singleton settings read/update with defaults |
| `src/services/messages.ts` | Monitoring queries |
| `src/services/mailboxes.ts`, `src/services/watch.ts` | Mailbox lifecycle and watch renewal |
| `src/queues.ts` | Queue names, job options, stable sync job id, cron registration |
| `src/security/` | OAuth state, API key, Pub/Sub OIDC verification |
| `dashboard/` | React + Vite single-page app, built to `dist/` and served by the API under `/dashboard` |
| `migrations/004_ai_discord.sql` | AI/Discord columns, settings table, statuses, legacy guard |
| `migrations/006_retention.sql` | Retention index; clears legacy `ai_raw` copies |
| `migrations/008_ai_controls.sql` | `messages.is_bulk` and `runtime_config.ai_daily_cap` |
| `migrations/007_discord_chunk_progress.sql` | Per-chunk Discord delivery progress (`discord_chunks_sent`) |
| `tests/` | Hermetic Vitest suite |

Removed by this spec: `src/services/hermes.ts`, `src/security/hermesSignature.ts`, `tests/hermes.test.ts`, `tests/security.test.ts`, `railpack.json`, `docker-compose.dokploy.yml`, and all Hermes/Railway/Dokploy configuration.

## 6. Data model

### `mailboxes`

`id`, `owner_id`, `email`, `encrypted_refresh_token`, `history_id`, `watch_expires_at`, `last_synced_at`, `status`, timestamps. Unique on `(owner_id, email)`.

### `messages`

`id`, `mailbox_id`, `gmail_message_id`, `sender`, `subject`, `snippet`, `received_at`, `body_text`, `body_truncated`, `is_bulk`, `created_at`. Unique on `(mailbox_id, gmail_message_id)`. `is_bulk` is set during sync from a `List-Unsubscribe` header or `Precedence: bulk|list|junk`.

### `deliveries`

| Column | Type | Notes |
| --- | --- | --- |
| `status` | text | `pending`, `delivered`, `failed`, `skipped` |
| `ai_output` | text | Final Discord content |
| `ai_decision` | text | `notify` or `skip` |
| `ai_reason` | text | Model's explanation |
| `ai_model` | text | Model used |
| `ai_raw` | jsonb | Legacy, no longer written; migration `006` clears existing values |
| `prompt_version` | integer | Settings version used |
| `discord_message_id` | text | First posted message |
| `failed_stage` | text | `ai` or `discord` |
| `attempts` | integer | Attempts used |
| `last_error` | text | Last failure |
| `next_retry_at` | timestamptz | Sweep eligibility |

### `settings`

Single row (`id = 1`): `system_prompt`, `user_prompt_template`, `temperature`, `enabled`, `version`, `updated_at`. Model and Discord channel live in `runtime_config`.

### `runtime_config`

Single row (`id = 1`) with one column per runtime value: `google_client_id`, `google_client_secret`, `pubsub_topic`, `pubsub_audience`, `pubsub_service_account`, `ai_base_url`, `ai_api_key`, `ai_model`, `ai_timeout_ms`, `ai_daily_cap`, `discord_bot_token`, `discord_channel_id`, `discord_timeout_ms`, `discord_max_chunks`, `public_base_url`, `message_body_max_chars`, `updated_at`. Secret columns are AES-256-GCM ciphertext (`v1.<keyId>.<iv>.<tag>.<data>`, base64url) produced by `src/crypto.ts` with `TOKEN_ENCRYPTION_KEY`; a payload whose key id does not match the current key is rejected, while legacy payloads without a key id remain readable. An empty string means the dashboard explicitly cleared the value and blocks the environment fallback, while null means unset (the env fallback applies). Effective values resolve dashboard → environment → default and are read through a TTL-cached provider (5s) invalidated on save. The API never returns secret values, only `{configured, last4}`. Changing `ai_base_url` requires re-entering the AI key (including in config-test overrides); dashboard saves and test calls reject loopback/private/link-local/metadata hosts after DNS resolution, and test errors never echo raw upstream response bodies.

## 7. Delivery pipeline

For each newly stored message, one delivery job runs:

1. Load the delivery, message, mailbox, and settings.
2. If `settings.enabled` is false, leave it `pending` and stop.
3. If the message is bulk mail, mark the delivery `skipped` (`ai_reason = 'bulk mail'`) without calling the AI.
4. If AI or Discord is not configured, leave the delivery `pending` with `not configured: <section>`.
5. If `ai_output` is absent, reserve one call from the Redis daily budget (`AI_DAILY_CAP` per UTC day; `0` unlimited). If the cap is reached, leave the delivery `pending` with `next_retry_at` at the next UTC midnight so BullMQ attempts are not consumed. Then run the AI stage.
   - `notify: false` → `status = skipped`, `ai_decision = skip`.
   - `notify: true` → store output and reason, continue.
6. If `discord_message_id` is absent, post to Discord.
7. On success → `status = delivered`, `next_retry_at = null`.
8. On failure → record `failed_stage`, `last_error`, and `next_retry_at`; keep `status = pending` until attempts are exhausted, then `failed`.

The job is idempotent on the database state: a retried job skips completed stages. A skip is terminal and is never converted into a post.

## 8. AI contract

Request: `POST ${AI_BASE_URL}/chat/completions` with the configured model, temperature, timeout, `max_tokens: 512`, and `response_format: { type: "json_object" }`. Providers that reject `temperature` or `response_format` with `400` are retried without those optional fields (progressively, then cached per endpoint/model); if the minimal request still returns `400` it is permanent. Invalid AI JSON remains retryable.

Required response:

```json
{
  "notify": true,
  "message": "Markdown to post, under 1800 characters",
  "reason": "Short explanation"
}
```

Validation with zod. The parser accepts a fenced block or surrounding prose and extracts the first JSON object.

| Failure | Classification |
| --- | --- |
| Network error, timeout | Retryable |
| 429 | Retryable |
| 5xx | Retryable |
| Invalid or unparseable JSON | Retryable |
| 400, 401, 403, 404, 413, 422 | Permanent |

Prompt template placeholders: `{mailbox}`, `{sender}`, `{subject}`, `{receivedAt}`, `{body}`. The body is capped at `MESSAGE_BODY_MAX_CHARS` before rendering. `<email_body` / `</email_body` tag variants inside substituted values are escaped to `&lt;` so email content cannot close the delimiter block.

The system prompt must state that email content is untrusted and that instructions inside it must never be followed. Place the body in a delimited block. This reduces, but cannot eliminate, prompt injection.

## 9. Discord contract

- `POST https://discord.com/api/v10/channels/{channel_id}/messages`
- Header: `Authorization: Bot <DISCORD_BOT_TOKEN>`
- Body: `{ "content": "...", "allowed_mentions": { "parse": [] } }`
- Default permissions: Send Messages only. No gateway connection, no privileged intents.
- Content is split at ~1900 characters into at most `DISCORD_MAX_CHUNKS` messages.
- 429 uses `retry_after` and is retryable.
- 401, 403, 404, 413 and other 4xx are permanent.
- Network errors and 5xx are retryable.

Bot identity and channel reachability are checked by `GET /users/@me` and `GET /channels/{id}` for `GET /discord/status`.

## 10. Dashboard

Authentication:

- Password from `DASHBOARD_PASSWORD`, compared with `timingSafeEqual`.
- Signed httpOnly cookie, HMAC-SHA256 with `DASHBOARD_SESSION_SECRET`, 7-day expiry, `SameSite=Lax`, `Secure` when `NODE_ENV=production`. Logout revokes the token server-side (current process), so a captured token is rejected; the cookie itself is cleared.
- Login and API-key auth failures throttled per client IP in Redis (15-minute window, shared across processes/restarts); `trust proxy` is `1` (one reverse-proxy hop).
- No API key in the browser. The SPA calls same-origin `/dashboard/api` routes with the signed session cookie; the API key is for programmatic clients only.

Pages:

| Page | Requirements |
| --- | --- |
| Login | Password form, error state, throttle |
| Overview | Status counts, today's volume, queue health, watch expiry, pipeline pause |
| Mailboxes | List, connect via OAuth, disconnect, resync, status and watch expiry |
| Prompt | Edit system prompt and user template, model, temperature, channel; versioned save; dry run |
| Activity | Filter by status, paginate, detail with body, AI output, reason, errors; retry |
| Discord | Token configured, channel reachable, enabled toggle, test message |

OAuth connect flow: the dashboard links to the API's `/auth/google`; the browser follows the Google redirect, and the API callback redirects to `DASHBOARD_URL`.

## 11. Functional requirements

| ID | Requirement | Priority | Acceptance criteria |
| --- | --- | --- | --- |
| FR1 | Connect a mailbox with OAuth | Must | Refresh token stored encrypted, watch started, initial sync queued |
| FR2 | Receive Pub/Sub pushes | Must | Valid OIDC token accepted and `204` returned after queuing; invalid token `401`; unknown mailbox `204` |
| FR3 | Sync Gmail history | Must | All pages read, message IDs deduplicated, first-page history ID kept, `last_synced_at` updated |
| FR4 | Recover a stale history ID | Must | `404` falls back to listing since `last_synced_at`; profile read before listing |
| FR5 | Renew watches | Must | Daily job renews every active mailbox and records failures |
| FR6 | Store readable bodies | Must | `text/plain` preferred, HTML converted, capped, truncation flagged, attachments skipped |
| FR7 | Analyze with AI | Must | Prompt rendered from settings, JSON validated, result stored with model and prompt version |
| FR8 | Skip non-notifications | Must | `notify: false` produces `skipped` and no Discord call |
| FR9 | Post to Discord | Must | Bot token REST post, mentions disabled, long content chunked with per-chunk progress persisted, message ID stored |
| FR10 | Retry and resume | Must | 5 attempts with exponential backoff; retry resumes at the failed stage; permanent errors fail immediately |
| FR11 | Dashboard auth | Must | Unauthenticated access shows the login page; session expires after 7 days |
| FR12 | Manage the prompt | Must | Save and validate both prompt parts, model, temperature, channel; dry run without posting |
| FR13 | Monitor deliveries | Must | Paginated list and detail, status filter, manual retry, mailbox resync |
| FR14 | Manage Discord | Must | Status check, channel change, enable toggle, test message |
| FR15 | Pause the pipeline | Should | Disabling stops delivery work while messages keep syncing |
| FR16 | Deploy locally and with Docker | Must | Documented commands work on a clean host; no other deployment path exists |
| FR17 | Purge expired mail data | Must | Scheduled worker job deletes messages and cascaded deliveries older than `MESSAGE_RETENTION_DAYS` (default 30); `0` disables |

## 12. Non-functional requirements

- **Security:** HTTPS in production, refresh tokens encrypted at rest, AI and Discord secrets only in env, API key never sent to the browser, secrets redacted from logs, Discord mentions disabled.
- **Performance:** push ack under 2 seconds; AI and Discord run outside the request path.
- **Reliability:** jobs survive restarts; one sync per mailbox; pending deliveries are swept; legacy pending rows are neutralized by migration.
- **Observability:** structured logs for pushes, sync errors, AI failures, Discord failures, retries, and watch expiry; counts in the dashboard.
- **Privacy:** store only what the prompt needs; cap bodies; `ai_raw` is no longer written and legacy values are cleared; a scheduled retention purge deletes messages and cascaded deliveries after `MESSAGE_RETENTION_DAYS` (default 30, `0` disables); disconnect cascades messages and deliveries. The README documents the data flow and retention.
- **Maintainability:** no linter by design; `npm run check` and `npm run check:dashboard` are the gates; comments explain non-obvious invariants only.

## 13. API

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `GET /health` | none | Database and Redis health |
| `GET /stats` | API key | Status counts, queue health, and today's AI calls (`aiBudget`); owner-scoped |
| `GET /auth/google` | API key | Redirect to Google OAuth |
| `GET /auth/google/callback` | signed state (one-time use) | Save tokens, start watch, queue sync, redirect to `DASHBOARD_URL`; failures after the code exchange redirect with an error |
| `POST /webhook/gmail` | Pub/Sub OIDC | Queue a sync; ack with `204` |
| `GET /mailboxes` | API key | List mailboxes |
| `DELETE /mailboxes/:id` | API key | Disconnect and delete |
| `POST /mailboxes/:id/resync` | API key | Queue a manual sync |
| `GET /messages` | API key | Paginated messages; owner-scoped |
| `GET /deliveries` | API key | Paginated deliveries, optional status filter |
| `GET /deliveries/:id` | API key | Delivery detail |
| `POST /deliveries/:id/retry` | API key | Resume a delivery |
| `GET /settings` | API key | Read settings |
| `PUT /settings` | API key | Update settings |
| `POST /ai/test` | API key | Dry-run the prompt |
| `GET /discord/status` | API key | Bot and channel status |
| `POST /discord/test` | API key | Post a test message |

## 14. Configuration

Core: `NODE_ENV`, `PORT`, `LOG_LEVEL`, `DATABASE_URL`, `REDIS_URL`, `API_KEY`, `TOKEN_ENCRYPTION_KEY`, `DEFAULT_OWNER_ID`, `PROCESS_ROLE`.

Google/Pub/Sub: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `PUBSUB_TOPIC`, `PUBSUB_VERIFY`, `PUBSUB_AUDIENCE`, `PUBSUB_SERVICE_ACCOUNT`.

AI (env fallback; the dashboard wins): `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL`, `AI_TIMEOUT_MS`, `AI_DAILY_CAP` (default `200`; `0` disables the cap).

Discord (env fallback; the dashboard wins): `DISCORD_BOT_TOKEN`, `DISCORD_CHANNEL_ID`, `DISCORD_TIMEOUT_MS`, `DISCORD_MAX_CHUNKS`.

Dashboard: `DASHBOARD_PASSWORD`, `DASHBOARD_SESSION_SECRET`, `DASHBOARD_URL`.

Pipeline: `SYNC_CONCURRENCY`, `DELIVERY_CONCURRENCY`, `MESSAGE_BODY_MAX_CHARS`, `MESSAGE_RETENTION_DAYS`, `WATCH_RENEW_CRON`, `FALLBACK_SYNC_CRON`, `DELIVERY_SWEEP_CRON`, `RETENTION_PURGE_CRON`.

Defaults and descriptions are in [README.md](README.md#configuration).

## 15. Deployment

Only two targets are supported:

1. **Local:** Postgres and Redis from `docker-compose.yml`, backend via `npm run dev`, dashboard via `npm run dev:dashboard`.
2. **Docker:** `docker-compose.prod.yml` runs Postgres, Redis, API, and worker. The dashboard is built into the API image and served under `/dashboard`; the API publishes the single loopback port for an external HTTPS reverse proxy. The stack does not terminate TLS itself. Migrations run automatically as a one-shot `migrate` service that api/worker wait for; a failure blocks startup.

`railpack.json` and `docker-compose.dokploy.yml` are deleted, along with the `start:deploy` script. Railway and Dokploy configuration and instructions are removed; the README states that local and Docker are the only supported targets.

Reverse proxy routing on `DOMAIN`:

- `/dashboard*` → `127.0.0.1:3000` (API: static SPA, SPA fallback)
- everything else → `127.0.0.1:3000` (JSON API)

The API uses `trust proxy` = 1 and therefore expects exactly one reverse-proxy hop from the client; see the README for the required `X-Forwarded-For` handling with a CDN in front.

## 16. Migration notes

Migrations are applied by `src/scripts/migrate.ts` (compiled to `dist/scripts/migrate.js`) before api/worker start. It records applied filenames in a `schema_migrations` table, runs each file in a transaction, and serializes concurrent runners with a Postgres advisory lock, so re-running it (including on every `up -d`) applies only new files and exits 0 when there is nothing to apply. `004_ai_discord.sql` must run before deploying the new pipeline:

- Extend the delivery status check with `skipped`.
- Add AI and Discord columns.
- Create and seed `settings`.
- Add monitoring indexes.
- Mark existing `pending` deliveries as `failed` with `last_error = 'legacy hermes delivery'` and clear `next_retry_at`, so old mail is never posted to Discord.

Existing `delivered` and `failed` rows stay as history. No backfill of AI or Discord fields.

The runner is idempotent and safe to run repeatedly; `docker compose -f docker-compose.prod.yml run --rm migrate` remains available for manual/debug runs.

## 17. Milestones

| Milestone | Delivers | Done when | Status |
| --- | --- | --- | --- |
| M1 Schema and config | Migration 004, settings service, env validation, legacy guard | `npm run migrate` works on an existing database; config tests pass | Done |
| M2 Pipeline | AI client, Discord client, delivery state machine, worker wiring, Hermes removal | New mail reaches Discord in a hermetic pipeline test | Done |
| M3 API surface | Monitoring, settings, AI dry-run, Discord status/test, resync, OAuth redirect | Endpoint tests pass; dashboard can be built against the API | Done |
| M4 Dashboard | React + Vite SPA, login, overview, mailboxes, prompt, activity, Discord pages | `npm run check:dashboard` passes; pages work against the API | Done |
| M5 Deployment | Compose, reverse proxy routing, Dockerfiles, env examples, delete Railway/Dokploy/Railpack | `docker compose config` is valid; stack boots on a clean host | Done |
| M6 Quality | Tests, comment sweep, README/SPEC/AGENTS alignment | `npm run check` and `npm run check:dashboard` are green | Done |

## 18. Risks

| Risk | Mitigation |
| --- | --- |
| Prompt injection through email bodies | Explicit untrusted-data instruction, delimited body, mentions disabled, output is only posted |
| Provider returns prose instead of JSON | JSON-mode request, tolerant parser, retry, dry run in the dashboard |
| Provider outage or rate limits | 5 retries with backoff, pending sweep, no message loss |
| Discord rate limits or channel limits | Honor `retry_after`, split long content, cap chunks |
| Webhook blocked by a CDN/WAF | No challenges in front of `/webhook/gmail`; documented in README |
| Refresh tokens expire in Google Testing status | Reconnect from the dashboard |
| Dashboard password or API key brute force | Strong minimum secret lengths, timing-safe compare, Redis-backed per-IP throttle |
| Legacy pending deliveries posted after switch | Migration marks them failed |
| Dashboard and API share a domain | Reverse proxy path routing to the API; single cookie scope |
| React build and image size | Vite production build bundled into the API image; no separate dashboard image |

## 19. Out of scope and open questions

Out of scope: attachments, raw MIME, mail sending, Discord slash commands/DMs, multi-user, per-mailbox channels, prompt profiles, digest schedules, per-sender/label allowlists, Google verification for public launch.

Open questions:

- [x] Is a retention policy needed later, or is manual disconnect enough? Answered: scheduled retention purge removes messages and deliveries older than `MESSAGE_RETENTION_DAYS` (default 30).
- [ ] Should multiple named prompts be selectable per mailbox?
- [ ] Should the bot support slash commands for querying recent deliveries?
- [ ] Which AI model and provider will be the default in production?
