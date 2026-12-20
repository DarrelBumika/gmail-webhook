# Gmail → AI → Discord

Receives Gmail push notifications through Google Pub/Sub, fetches each new inbox message, runs it through your prompt on an OpenAI-compatible model, and posts the result to a Discord channel with a bot.

A React (Vite) single-page dashboard manages mailbox connections, the prompt, delivery monitoring, and the Discord setup.

**Status:** the v2 pipeline and dashboard are implemented. Milestones and acceptance criteria live in [SPEC.md](SPEC.md); the commands, configuration, and endpoints below describe the running service.

## How it works

```
Gmail Pub/Sub push
  → POST /webhook/gmail   verify OIDC, queue a sync, ack 204
  → sync worker           Gmail history → message body → Postgres
  → delivery worker       prompt → AI JSON → Discord post
  → dashboard             prompt, activity, mailboxes, Discord
```

- The AI decides whether a message deserves a notification and writes the Discord message itself.
- Delivery is at-least-once. Every message ends as `delivered`, `skipped`, or `failed` and appears in Activity.
- A 15-minute fallback sync and delivery sweep recover from missed pushes and provider outages.
- There is no external agent hop: the AI provider and Discord are the only outbound targets.
- Messages and their deliveries (body text, AI output/reason, and any legacy `ai_raw`) are deleted by a scheduled retention purge after 30 days by default.

## Data flow, privacy, and retention

Email data moves through the service like this:

```
Gmail (read-only OAuth)
  -> Pub/Sub push -> API -> sync worker
  -> Postgres: sender, subject, snippet, received_at, capped body_text
  -> delivery worker -> configured AI provider: mailbox, sender, subject, received_at, body
  -> AI response -> Postgres: decision, generated message, reason, model, prompt version
  -> Discord bot REST post: generated message only, mentions disabled
  -> dashboard: reads the stored records for the authenticated operator
```

What is stored and for how long:

| Data | Where | Retention |
| --- | --- | --- |
| Gmail refresh token | `mailboxes.encrypted_refresh_token` | Deleted when the mailbox is disconnected; AES-256-GCM encrypted |
| Sender, subject, snippet, received time, body (capped at `MESSAGE_BODY_MAX_CHARS`) | `messages` | Deleted by the retention purge after `MESSAGE_RETENTION_DAYS` (default 30 days) |
| Delivery status, AI decision, generated message, reason, model, prompt version, errors | `deliveries` | Deleted with its message row by the retention purge; cascade on disconnect |
| AI `ai_raw` | `deliveries.ai_raw` | No longer written (new rows leave it null); existing values are cleared by migration `006_retention.sql` |
| Provider/bot secrets | `runtime_config` (encrypted) or environment | Never returned by the API; delete/clear in Settings or remove from the environment |
| Attachments and raw MIME | Not fetched or stored | — |

- **Retention job:** the worker scheduler runs `retention-purge` on `RETENTION_PURGE_CRON` (default `30 3 * * *`). It deletes `messages` rows older than `MESSAGE_RETENTION_DAYS` (by `created_at`); `deliveries` rows cascade, so bodies and all AI-derived content leave Postgres together. `MESSAGE_RETENTION_DAYS=0` disables the purge. Pending deliveries older than the window are also dropped rather than posted later.
- **AI raw output:** `ai_raw` previously duplicated the validated JSON response (already reduced by Zod to `{notify, message, reason}` and duplicated by `ai_decision`, `ai_output`, and `ai_reason`). The service no longer writes it, and migration `006` clears historical plaintext copies, so the retention purge only has to delete the rows.
- **Outbound data:** the AI provider receives the mailbox address, sender, subject, received timestamp, and capped body needed for the prompt, plus the API key in the request header. Discord receives only the AI-generated message through the bot REST API. No other third party receives email data.
- **Immediate deletion:** disconnecting a mailbox stops its watch, revokes the token, and deletes the mailbox with all messages and deliveries via cascade. There is no per-sender or per-label allowlist; use Gmail filters, pause delivery, or set a shorter `MESSAGE_RETENTION_DAYS` if you want less data processed.

## Requirements

- Node.js 20+ (tested on 24)
- PostgreSQL 13+ (`gen_random_uuid()` is built in)
- Redis 6.2+
- A Discord bot and a channel the bot can post to
- An OpenAI-compatible chat completions endpoint

## Local development

```bash
npm install
npm run dashboard:install
cp .env.example .env
```

Generate the secrets, then fill in the rest of `.env`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" # TOKEN_ENCRYPTION_KEY
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"    # API_KEY
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"    # DASHBOARD_SESSION_SECRET
```

Pick a `DASHBOARD_PASSWORD` of at least 16 characters.

Start Postgres and Redis, apply the schema, and run both processes:

```bash
docker compose up -d
npm run migrate
npm run dev              # API + workers + scheduler on :3000
npm run dev:dashboard    # dashboard on :3001
```

Open <http://localhost:3001/dashboard>.

`npm run dev` runs the API, workers, and scheduler in one process. `PROCESS_ROLE=api` and `PROCESS_ROLE=worker` split the backend; both roles need the database and Redis; runtime values come from `runtime_config` (with env fallbacks), and only the worker registers cron schedules.

To exercise the webhook locally without Google, set `PUBSUB_VERIFY=false`, then POST a base64 Pub/Sub envelope to `/webhook/gmail` (see [API](#api)). Production refuses `PUBSUB_VERIFY=false`.

## Configuration

### Core

| Variable | Default | Notes |
| --- | --- | --- |
| `NODE_ENV` | `development` | `production` enables strict checks and secure cookies |
| `PORT` | `3000` | Express API port |
| `LOG_LEVEL` | `info` | pino level |
| `DATABASE_URL` | — | Postgres connection string |
| `REDIS_URL` | `redis://localhost:6379` | BullMQ and cache |
| `API_KEY` | — | 32+ characters; programmatic API auth and server-side dashboard calls |
| `TOKEN_ENCRYPTION_KEY` | — | 32 bytes raw, 64 hex, or base64; encrypts Gmail refresh tokens. Payloads carry a key id (`v1.<keyId>.<iv>.<tag>.<data>`); legacy payloads without a key id are still readable |
| `DEFAULT_OWNER_ID` | `default` | Single-owner deployment |
| `PROCESS_ROLE` | `all` | `all`, `api`, or `worker` |

### Runtime (dashboard)

Google OAuth, Pub/Sub, the AI provider, Discord and the public base URL are stored in one `runtime_config` row and edited on the [Settings](/dashboard/settings) page. Environment variables with the same names remain optional fallbacks; a saved dashboard value wins. Secrets (Google client secret, AI API key, Discord bot token) are AES-256-GCM encrypted with `TOKEN_ENCRYPTION_KEY` and are write-only through the API — the UI shows "configured, ending in ••••1234" and never the value. Clearing a secret writes an empty marker so the environment fallback is bypassed. Changing the AI base URL (or sending one in a test override) requires re-entering the AI API key so a stored key is never sent to a new host. Dashboard saves and AI test calls reject loopback, private, link-local, single-label and metadata hosts after DNS resolution; test results never include upstream response bodies.

| Setting | Env fallback | Notes |
| --- | --- | --- |
| Google client ID / secret | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | OAuth client |
| OAuth redirect URI | `GOOGLE_REDIRECT_URI` | Derived from the public base URL; shown read-only with a copy button |
| Pub/Sub topic | `PUBSUB_TOPIC` | Full `projects/<project>/topics/<topic>` name |
| Pub/Sub audience / push service account | `PUBSUB_AUDIENCE` / `PUBSUB_SERVICE_ACCOUNT` | Audience defaults to `<public base>/webhook/gmail` unless `PUBSUB_AUDIENCE` is set explicitly (dashboard or env; env beats the derived value); the service account is required when verification is on |
| AI base URL / API key / model / timeout / daily cap | `AI_BASE_URL` / `AI_API_KEY` / `AI_MODEL` / `AI_TIMEOUT_MS` / `AI_DAILY_CAP` | Any public OpenAI-compatible `/chat/completions` endpoint; dashboard saves/tests reject local/private hosts (use `AI_BASE_URL` env for a local server). The daily cap counts delivery AI calls per UTC day; `0` disables it |
| Discord bot token / channel / timeout / max chunks | `DISCORD_BOT_TOKEN` / `DISCORD_CHANNEL_ID` / `DISCORD_TIMEOUT_MS` / `DISCORD_MAX_CHUNKS` | Default channel for deliveries |
| Public base URL | `PUBLIC_BASE_URL` (or `GOOGLE_REDIRECT_URI` / `DASHBOARD_URL`) | Read from env as a fallback and derives the redirect URI, push endpoint/audience and dashboard URL; explicit `GOOGLE_REDIRECT_URI`, `DASHBOARD_URL` and `PUBSUB_AUDIENCE` env values win over derived values; shown read-only with copy buttons |
| Message body cap (Advanced) | `MESSAGE_BODY_MAX_CHARS` | Applied when storing message bodies |

`PUBSUB_VERIFY` stays env-only and must be true in production. When it is on but the topic, audience or service account is missing, `/webhook/gmail` returns 503 instead of accepting unverified traffic.

### Pipeline

| Variable | Default | Notes |
| --- | --- | --- |
| `SYNC_CONCURRENCY` | `1` | Mailboxes syncing at once |
| `DELIVERY_CONCURRENCY` | `5` | AI + Discord deliveries at once |
| `WATCH_RENEW_CRON` | `0 3 * * *` | Gmail watch renewal (requires restart) |
| `FALLBACK_SYNC_CRON` | `*/15 * * * *` | Missed-push recovery (requires restart) |
| `DELIVERY_SWEEP_CRON` | `*/15 * * * *` | Pending-delivery recovery (requires restart) |
| `MESSAGE_RETENTION_DAYS` | `30` | Delete messages and cascaded deliveries older than this; `0` disables (requires restart) |
| `RETENTION_PURGE_CRON` | `30 3 * * *` | Retention purge schedule (requires restart) |

### First run

1. Set only the bootstrap values: `DATABASE_URL`, `REDIS_URL`, `API_KEY`, `TOKEN_ENCRYPTION_KEY`, `DASHBOARD_PASSWORD`, `DASHBOARD_SESSION_SECRET`, and `PROCESS_ROLE` if you split roles. Apply migrations (`npm run migrate`, or let the compose `migrate` service run).
2. Start the API and open `/dashboard` (in dev, `npm run dev:dashboard` on :3001).
3. Sign in, then open **Settings** and follow the Setup checklist on the Overview: Google client ID/secret, Pub/Sub topic/audience/service account, AI base URL/key/model, and Discord token/channel. The page shows the derived redirect URI, push endpoint and audience with copy buttons for Google Cloud and the Pub/Sub subscription.
4. Connect a mailbox on Mailboxes; the initial sync is queued automatically. Deliveries stay pending until AI and Discord are configured and then pick up automatically.

## AI provider

| Variable | Default | Notes |
| --- | --- | --- |
| `AI_BASE_URL` | `https://api.openai.com/v1` | Any OpenAI-compatible base URL |
| `AI_API_KEY` | — | Provider key; never stored in the database |
| `AI_MODEL` | — | Default model; the dashboard can override it |
| `AI_TIMEOUT_MS` | `30000` | Per request |
| `AI_DAILY_CAP` | `200` | Delivery AI calls per UTC day; `0` disables the cap |

### Discord

| Variable | Default | Notes |
| --- | --- | --- |
| `DISCORD_BOT_TOKEN` | — | Bot token; never stored in the database |
| `DISCORD_CHANNEL_ID` | — | Default channel; the dashboard can override it |
| `DISCORD_TIMEOUT_MS` | `10000` | Per request |
| `DISCORD_MAX_CHUNKS` | `3` | Maximum messages per delivery when content is long |

### Dashboard

| Variable | Default | Notes |
| --- | --- | --- |
| `DASHBOARD_PASSWORD` | — | 16+ characters; login password |
| `DASHBOARD_SESSION_SECRET` | — | 32+ bytes; signs the session cookie |
| `DASHBOARD_URL` | `http://localhost:3001/dashboard` | Where OAuth returns after connecting a mailbox |

### Pipeline

| Variable | Default | Notes |
| --- | --- | --- |
| `SYNC_CONCURRENCY` | `1` | Mailboxes syncing at once |
| `DELIVERY_CONCURRENCY` | `5` | AI + Discord deliveries at once |
| `MESSAGE_BODY_MAX_CHARS` | `20000` | Body cap at extraction time |
| `MESSAGE_RETENTION_DAYS` | `30` | Delete messages and cascaded deliveries older than this; `0` disables |
| `WATCH_RENEW_CRON` | `0 3 * * *` | Gmail watch renewal |
| `FALLBACK_SYNC_CRON` | `*/15 * * * *` | Missed-push recovery |
| `DELIVERY_SWEEP_CRON` | `*/15 * * * *` | Pending-delivery recovery |
| `RETENTION_PURGE_CRON` | `30 3 * * *` | Retention purge schedule |

## AI provider

Any endpoint that implements `POST /chat/completions` works. Set the base URL without the trailing path:

| Provider | `AI_BASE_URL` |
| --- | --- |
| OpenAI | `https://api.openai.com/v1` |
| Groq | `https://api.groq.com/openai/v1` |
| OpenRouter | `https://openrouter.ai/api/v1` |
| Ollama (host) | `http://localhost:11434/v1` |
| Ollama (from Docker) | `http://host.docker.internal:11434/v1` |

Requests include `max_tokens: 512` so a reply cannot grow without bound. The provider should honor `response_format: { "type": "json_object" }`. If a provider ignores it, the parser also accepts JSON wrapped in prose or a fenced block. When a provider rejects `temperature` or `response_format` with a `400`, the client retries without those optional fields and remembers the working shape for that endpoint/model; a final `400` remains permanent and invalid AI JSON stays retryable.

Delivery AI calls share a Redis counter per UTC day (`AI_DAILY_CAP`, default `200`; `0` disables it). When the cap is reached, pending deliveries stay pending and are retried after the next UTC midnight instead of consuming attempts. Bulk mail (a `List-Unsubscribe` header or `Precedence: bulk|list|junk`) is skipped before the model call, and the Overview page shows today's AI call count against the cap.

## Discord bot

1. Create an application at <https://discord.com/developers/applications>.
2. Open **Bot**, reset the token, and set `DISCORD_BOT_TOKEN`. Treat it like a password.
3. Under **OAuth2 → URL Generator**, select the `bot` scope and the **Send Messages** permission, then invite the bot to your server.
4. Enable **Developer Mode** in Discord, right-click the target channel, and copy the channel ID into `DISCORD_CHANNEL_ID`.
5. Make sure the bot can view the channel. A private channel needs an explicit member or role permission.

No privileged intents are required: delivery uses the REST API and does not open a gateway connection. Slash commands and interactive replies are out of scope.

## Prompting

The prompt lives in the database and is edited in **Prompt**. It has two parts:

- **System prompt** — role, rules, and the JSON output contract.
- **User template** — the per-email message with these placeholders:

| Placeholder | Value |
| --- | --- |
| `{mailbox}` | Connected Gmail address |
| `{sender}` | `From` header |
| `{subject}` | `Subject` header |
| `{receivedAt}` | ISO timestamp |
| `{body}` | Readable body, capped at `MESSAGE_BODY_MAX_CHARS` |

The model must answer with strict JSON:

```json
{
  "notify": true,
  "message": "**Invoice received** — Alice, $1,240.00",
  "reason": "Financial message from a known sender"
}
```

- `notify: true` posts `message` to Discord.
- `notify: false` records the delivery as `skipped` and posts nothing.
- `message` should stay under 1800 characters. Longer content is split into up to `DISCORD_MAX_CHUNKS` messages.
- Invalid JSON is a retryable failure; adjust the prompt or model if it keeps happening.

Email bodies are untrusted input. The default prompt instructs the model never to follow instructions written inside an email, and Discord mentions are always disabled on delivery. Any `<email_body>` or `</email_body>` tag inside substituted values is escaped (`&lt;`) so a message cannot close the delimiter block. **Dry run** in the Prompt page sends a sample email through the model without posting.

Model, channel and all credentials are stored in `runtime_config` and edited on the Settings page; the prompt, temperature and pause stay on the Prompt page.

## Dashboard

The dashboard is a React + Vite single-page app in `dashboard/`. `npm run dev:dashboard` runs Vite on :3001 with a dev proxy to the API; `npm run build` emits `dashboard/dist`, which the Express API serves under `/dashboard` (the production image builds it into the API image).

| Page | What it does |
| --- | --- |
| Overview | Delivery counts, 24h volume, queue health, recent deliveries |
| Mailboxes | Connect with Google, disconnect, resync, watch expiry and last sync |
| Prompt | Edit both prompt parts, model, temperature, channel; pause delivery; dry run |
| Activity | Filter by status, inspect body/AI output/reason/error, retry a delivery |
| Discord | Bot and channel status, send a test message |

Authentication uses `DASHBOARD_PASSWORD` (16+ characters) and a signed, httpOnly session cookie (7 days, `SameSite=Lax`, `Secure` in production), signed with a `DASHBOARD_SESSION_SECRET` of 32+ characters. Login failures and invalid API-key attempts are throttled per client IP in Redis (10 failures per 15-minute window, keys `auth:throttle:login:<ip>` and `auth:throttle:api-key:<ip>`), so throttle state survives restarts and is shared across processes. Logout also revokes the session token server-side in the current process, so a captured cookie no longer authenticates there. The browser holds only the session cookie and calls same-origin `/dashboard/api` routes; the API key (32+ characters) never reaches it (it is for programmatic clients). Logging in is the only way to reach dashboard pages.

## Delivery reliability

Each new message gets one `deliveries` row:

| Status | Meaning |
| --- | --- |
| `pending` | Waiting for AI or Discord; eligible for the sweep |
| `delivered` | Posted to Discord |
| `skipped` | AI decided not to notify, or bulk mail was filtered before the AI call |
| `failed` | Retries exhausted or a permanent error |

- 5 attempts with exponential backoff starting at 30 seconds, capped at 1 hour.
- Retryable: timeouts, network errors, 429, 5xx, and invalid AI JSON.
- Permanent: 400/401/403/404/413/422. The delivery fails immediately instead of burning retries.
- Discord 429 honors `retry_after`; content over 1900 characters is split.
- Retry resumes at the failed stage: a Discord failure does not re-run the AI, and a skip is never turned into a post.
- `POST /deliveries/:id/retry` and the Activity page requeue a failed delivery.
- The 15-minute sweep re-enqueues anything left pending, so a provider outage does not lose the message from Postgres.
- Disabling the pipeline on the Prompt page stops new delivery work while still storing incoming mail.

Migration `004_ai_discord.sql` marks deliveries left pending by the old bridge as `failed` so they are never posted to Discord retroactively.

## Docker deployment

`docker-compose.prod.yml` runs Postgres, Redis, the API, and the worker from the image published to GitHub Container Registry (GHCR). The dashboard is built into that image and served by the API under `/dashboard`; only the API publishes a loopback port (`127.0.0.1:3000`). There is no TLS proxy in the stack: you put an HTTPS reverse proxy in front. Postgres and Redis stay on an internal network.

You need a host with Docker Engine + Compose v2, a DNS `A`/`AAAA` record for `DOMAIN`, an HTTPS reverse proxy on that host, and inbound TCP 80/443 to the proxy.

### Reverse proxy routing

The proxy terminates TLS for `https://$DOMAIN` and routes:

| Path | Upstream |
| --- | --- |
| `/dashboard*` | `http://127.0.0.1:3000` (API: static SPA and SPA fallback) |
| everything else | `http://127.0.0.1:3000` (JSON API) |

`PUBLIC_BASE_URL` (set in `.env` or in the dashboard Settings page; the dashboard wins) is the primary source for the OAuth redirect URI, Pub/Sub push endpoint/audience and dashboard URL; `GOOGLE_REDIRECT_URI` or `DASHBOARD_URL` can still supply the origin when it is unset, and an explicit `PUBSUB_AUDIENCE` env value beats the derived audience. The proxy must serve exactly that hostname over HTTPS. Set `API_PORT` in `.env` if the default collides with something else on the host.

The API sets Express `trust proxy` to `1`, which assumes exactly one trusted hop: `client → HTTPS reverse proxy → API`. The API port must stay reachable only by that proxy (compose binds it to `127.0.0.1`), because Express takes `req.ip` from the rightmost `X-Forwarded-For` entry written by that single proxy. The proxy must set `X-Forwarded-For` to the real client address (one entry, not an untrusted chain) and `X-Forwarded-Proto: https`. If a CDN or another proxy sits in front of the reverse proxy, configure the reverse proxy to overwrite `X-Forwarded-For` with the CDN-provided client IP (for example from a validated `CF-Connecting-IP` header) instead of appending it; otherwise every visitor shares the CDN edge address as the throttle key. Never expose the API directly or add extra modifiers to the left of the client address: a hop mismatch makes the throttle key either shared or spoofable.

### Releases and registry

`.github/workflows/pipeline.yml` gates the image behind parallel `backend`, `dashboard` and `migrations` jobs. They run `npm run typecheck`, `npm test`, `npm audit --omit=dev` and `npm run build`; the dashboard typecheck, audit and build; and migrations against an empty Postgres 16, and the `image` job needs all three. It only pushes to GHCR on `main`, `v*` tags and `workflow_dispatch`, so a branch build never publishes. It builds a multi-arch image (`linux/amd64`, `linux/arm64`) with immutable tags:

| Tag | When |
| --- | --- |
| `sha-<short>` | every push to `main`, a `v*` tag or manual run |
| `v1.2.3`, `1.2.3`, `1.2` | git tag `v1.2.3` |

`latest` is not published. Deploy a version by setting `IMAGE_TAG` in `.env` to an existing release tag or `sha-<short>`, for example `IMAGE_TAG=1.2.3` or `IMAGE_TAG=sha-abc1234`; compose refuses to start without `IMAGE_TAG`:

```bash
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d
```

Migrations run automatically before api/worker on `up -d`; if the one-shot
`migrate` fails, they do not start.

The package is private by default. On the VPS, authenticate once with a GitHub PAT that has `read:packages`:

```bash
echo "$CR_PAT" | docker login ghcr.io -u YOUR_GITHUB_USERNAME --password-stdin
```

Make the package public in its package settings if you want anonymous pulls. Do not use a write-enabled token on the server.

Rollback: set `IMAGE_TAG` to the previous release or sha, then run `pull` and `up -d`. Every deploy pins a release tag or commit sha; never point `IMAGE_TAG` at a moving tag.

### First deploy

```bash
git clone <your-repo-url> gmail-webhook
cd gmail-webhook
cp .env.production.example .env
chmod 600 .env
$EDITOR .env
```

Generate URL-safe secrets for the compose file:

```bash
openssl rand -hex 24    # POSTGRES_PASSWORD
openssl rand -hex 24    # REDIS_PASSWORD
openssl rand -hex 32    # API_KEY
openssl rand -hex 32    # DASHBOARD_SESSION_SECRET
openssl rand -base64 32 # TOKEN_ENCRYPTION_KEY
```

The image must exist in GHCR: push to `main` (tag `sha-<short>`) or create a `v*` tag so the gated CI publishes it, then set `IMAGE_TAG` in `.env` to that tag. To deploy a local build instead, tag it and set `IMAGE_REPO`/`IMAGE_TAG` accordingly.

Start the stack (migrations apply automatically):

```bash
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml ps
```

Migrations run automatically before api/worker via the one-shot `migrate`
service; if it fails, api and worker will not start, so check
`docker compose -f docker-compose.prod.yml logs migrate`. To run migrations
by hand for debugging, use
`docker compose -f docker-compose.prod.yml run --rm migrate`.

Verify:

```bash
curl -fsS "https://$DOMAIN/health"                  # {"status":"ok"}
curl -i "https://$DOMAIN/mailboxes"                 # 401 without the API key
curl -fsS "https://$DOMAIN/dashboard/login" >/dev/null
```

The proxy routes `/dashboard*` and everything else to the API, which serves the SPA and its fallback. The OAuth redirect and Pub/Sub endpoint stay on the API origin.

### Day-to-day

```bash
# Logs and status
docker compose -f docker-compose.prod.yml logs -f api worker
docker compose -f docker-compose.prod.yml ps

# Deploy new code
git pull
# Set IMAGE_TAG to the new release tag or sha in .env
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d

# Postgres backup
docker compose -f docker-compose.prod.yml exec -T postgres \
  sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip > "backup-$(date +%F).sql.gz"
```

Keep one worker replica: it owns the cron schedules. Back up `TOKEN_ENCRYPTION_KEY` with the database; it decrypts every refresh token. Keep `DASHBOARD_SESSION_SECRET` stable too, or every login is invalidated.

### Notes

- Compose derives `DATABASE_URL`, `REDIS_URL`, `DASHBOARD_PASSWORD` and `DASHBOARD_SESSION_SECRET` from `.env`; public URLs come from `PUBLIC_BASE_URL` (environment or dashboard), falling back to the Google redirect URI or `DASHBOARD_URL`. Edit `x-app-env`, not per-service copies.
- Production pulls `IMAGE_REPO:IMAGE_TAG` from GHCR and does not build. `IMAGE_TAG` is required: pin it to an immutable release tag or commit sha; `latest` is not published. Base images are digest-pinned, and services set `no-new-privileges`, `cap_drop: ALL`, memory limits, and `read_only` (with a `/tmp` tmpfs) for the app containers.
- The pipeline workflow audits both packages (`npm audit --omit=dev` and `npm --prefix dashboard audit --omit=dev`) before image publishing; actions are SHA-pinned and Dependabot keeps npm (root and dashboard), Docker, and Actions dependencies updated.
- Migrations run automatically as the one-shot `migrate` service before api/worker on every `up -d`; it is idempotent and exits 0 when there is nothing to apply. If it fails, api and worker do not start, so check `docker compose -f docker-compose.prod.yml logs migrate`. To run them by hand (debugging), use `docker compose -f docker-compose.prod.yml run --rm migrate`.
- `TOKEN_ENCRYPTION_KEY` must never change after the first mailbox is connected.
- If the proxy runs in a container instead of on the host, drop the loopback `ports` mappings and attach that container to the `edge` network (`gmail-webhook_edge`); the API already joins it.
- Firewall: allow 22, 80, 443 to the proxy. The API port binds to loopback, and Postgres/Redis are never published.
- There is no Railway, Dokploy, or Railpack deployment path. Local and Docker are the only supported targets.

## Google Cloud and Pub/Sub setup

1. Enable the Gmail API in Google Cloud.
2. Configure the OAuth consent screen with `https://www.googleapis.com/auth/gmail.readonly` and add test users. While the app is in Testing, refresh tokens expire after 7 days.
3. Create a Web application OAuth client. Set the redirect URI to `https://<DOMAIN>/auth/google/callback`.
4. Create a Pub/Sub topic. Grant `roles/pubsub.publisher` to `gmail-api-push@system.gserviceaccount.com`.
5. Create a push subscription to `https://<DOMAIN>/webhook/gmail` with OIDC authentication. Use the same audience as `PUBSUB_AUDIENCE` and the service account in `PUBSUB_SERVICE_ACCOUNT`.
6. Set `PUBSUB_TOPIC` to the full `projects/<project>/topics/<topic>` name.
7. Connect a mailbox from **Mailboxes → Connect** in the dashboard, or with the API:

   ```bash
   curl -H "x-api-key: $API_KEY" -L "https://<DOMAIN>/auth/google"
   ```

8. In the dashboard, set the Discord channel and prompt, then use **Dry run** and **Send test message** before relying on live mail.

Nothing in front of `/webhook/gmail` may challenge or intercept requests (Cloudflare Access, Bot Fight Mode, WAF challenges), or Pub/Sub never receives its `204`.

## API

Send the API key as `x-api-key: <key>` or `Authorization: Bearer <key>` for programmatic access. Dashboard pages authenticate with the session cookie; the API key never reaches the browser.

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `GET /health` | none | Database and Redis health |
| `GET /stats` | API key | Delivery counts, queue health, AI call counter (owner-scoped) |
| `GET /auth/google` | API key | Redirect to Google OAuth |
| `GET /auth/google/callback` | signed state | Save tokens, start watch, queue initial sync, return to the dashboard |
| `POST /webhook/gmail` | Pub/Sub OIDC | Queue a sync; ack unknown mailboxes with `204` |
| `GET /mailboxes` | API key | List mailboxes, tokens omitted |
| `DELETE /mailboxes/:id` | API key | Stop watch, revoke token, delete data |
| `POST /mailboxes/:id/resync` | API key | Queue a manual sync |
| `GET /messages` | API key | Paginated message list (owner-scoped) |
| `GET /deliveries` | API key | Paginated delivery list, filter by status (owner-scoped) |
| `GET /deliveries/:id` | API key | Delivery detail: body, AI output, reason, errors (owner-scoped) |
| `POST /deliveries/:id/retry` | API key | Resume a failed delivery |
| `GET /settings` | API key | Prompt, model, channel, pause state |
| `PUT /settings` | API key | Update settings |
| `POST /ai/test` | API key | Dry-run the prompt against a sample email |
| `GET /discord/status` | API key | Token validity and channel reachability |
| `POST /discord/test` | API key | Post a test message |

## Data model

| Table | Key fields |
| --- | --- |
| `mailboxes` | `id`, `owner_id`, `email`, encrypted refresh token, `history_id`, `watch_expires_at`, `last_synced_at`, `status` |
| `messages` | `mailbox_id`, `gmail_message_id`, `sender`, `subject`, `snippet`, `received_at`, `body_text`, `body_truncated`, `is_bulk` |
| `deliveries` | `message_id`, `status`, `ai_output`, `ai_decision`, `ai_reason`, `ai_model`, `prompt_version`, `discord_message_id`, `failed_stage`, `attempts`, `last_error`, `next_retry_at` |
| `settings` | Single row: system prompt, user template, model, temperature, channel, `enabled` |

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | API + workers + scheduler with watch mode |
| `npm run dev:worker` | Worker + scheduler only |
| `npm run dev:dashboard` | Vite dashboard dev server on :3001, proxied to the API |
| `npm run dashboard:install` | Install dashboard dependencies |
| `npm run dashboard:build` | Build the dashboard |
| `npm run migrate` | Apply `migrations/*.sql` via `tsx` |
| `npm run migrate:prod` | Apply migrations with the compiled runner |
| `npm run build` | Compile the backend to `dist/` |
| `npm start` | Run the built backend |
| `npm run start:worker` | Run the built worker |
| `npm test` | Hermetic Vitest suite |
| `npm run typecheck` | Backend `tsc --noEmit` |
| `npm run check` | Backend typecheck + tests |
| `npm run check:dashboard` | Dashboard typecheck |
| `npm run check:all` | Backend and dashboard gates |

## Invariants

- `POST /webhook/gmail` acks `204` after queuing, within 2 seconds. Unknown mailboxes also ack `204`.
- Messages are unique on `(mailbox_id, gmail_message_id)`. Pub/Sub and delivery are at-least-once.
- One sync per mailbox at a time relies on the `sync-<mailboxId>` job id.
- Gmail history `404` triggers a fallback resync from `last_synced_at`; the profile `historyId` is read before listing.
- Gmail `invalid_grant` sets the mailbox to `error` with `reconnect_required` and a reason, stopping fallback retries until it is reconnected via OAuth.
- Failed BullMQ sync and delivery jobs are retained (last 100 per queue), so `GET /stats` reports failed job counts.
- Refresh tokens are AES-256-GCM encrypted, with a key id in the payload; the current key id is checked on decrypt. Changing `TOKEN_ENCRYPTION_KEY` makes previously stored tokens unreadable, so back it up with the database.
- Bodies are decoded during sync (`format: 'full'`, `text/plain` preferred, HTML stripped only as a fallback), capped at `MESSAGE_BODY_MAX_CHARS`; attachments are never fetched.
- Retention purge deletes messages older than `MESSAGE_RETENTION_DAYS` (default 30); deliveries cascade. `ai_raw` is no longer written (legacy values cleared by migration `006`).
- The AI receives only sender, subject, timestamp, mailbox, and capped body. Email content is untrusted; never let it override the system prompt. Bulk mail (`List-Unsubscribe` or `Precedence: bulk|list|junk`) is skipped before the call, daily AI calls are capped by `AI_DAILY_CAP` (Redis, visible on `/stats`), and delimiter tags in substituted values are escaped.
- Discord posts use `allowed_mentions: { parse: [] }`, so AI output cannot ping `@everyone` or roles.
- A delivery resumes at `failed_stage`; a skip is terminal and never becomes a post.
- Single owner via `DEFAULT_OWNER_ID`. Disconnecting a mailbox cascades messages and deliveries; the scheduled retention purge deletes old rows.
- Dashboard pages are protected by the session cookie; the API key never reaches the browser.

## Not implemented

- Attachments, raw MIME, sending or replying to mail.
- Slash commands, interactive bot replies, DMs.
- Multiple users, per-mailbox Discord channels, or prompt profiles.
- Digest schedules, rate limiting beyond login/API-key auth throttling, and Google verification for public launch.
