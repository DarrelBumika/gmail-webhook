# Gmail Webhook Backend

Receives Gmail inbox change notifications through Google Pub/Sub, stores new message metadata in Postgres, and forwards signed events to one HTTPS webhook per mailbox.

Implements the v1 scope in [PRD Gmail Webhook Backend.md](./PRD%20Gmail%20Webhook%20Backend.md).

## Architecture

- `src/app.ts` — Express API. Verifies the Pub/Sub OIDC token, finds the mailbox, and queues a sync before returning `204`.
- `src/queues.ts` — BullMQ queues and job options. One `sync:<mailboxId>` job id coalesces repeated pushes; sync jobs for the same mailbox cannot run concurrently.
- `src/services/sync.ts` — reads Gmail history, fetches message metadata, inserts with `ON CONFLICT (mailbox_id, gmail_message_id) DO NOTHING`, and creates deliveries.
- `src/services/delivery.ts` — POSTs signed JSON to the target URL, retries 5 times with exponential backoff, and records attempts/errors.
- `src/services/discord.ts` — optional: posts a plain message to one Discord channel through your bot for each new email (own `discord` queue, 5 retries; independent of webhook delivery).
- `src/services/watch.ts` — renews Gmail watches for all active mailboxes.
- `src/workers/index.ts` — workers plus the scheduler (watch renewal, 15-minute fallback sync, pending-delivery sweep).
- `migrations/001_init.sql` — schema and indexes.
- `docker-compose.prod.yml` / `Caddyfile` — VPS stack with Caddy TLS; Postgres and Redis stay internal.

## Discord notifications (optional)

Each newly stored email posts a short message to a Discord channel using your bot:

```
📧 New email to me@example.com
From: Alice <alice@example.com>
Subject: Hello
> First line of the email...
```

1. Create an application at the [Discord Developer Portal](https://discord.com/developers/applications), add a **Bot**, and copy its token.
2. Invite it to your server (OAuth2 → URL Generator → scope `bot`) and make sure it has **View Channel** and **Send Messages** on the target channel.
3. Enable Developer Mode in Discord, right-click the channel → **Copy Channel ID**.
4. Set `DISCORD_BOT_TOKEN` and `DISCORD_CHANNEL_ID` in `.env` and restart. Leave them empty to keep Discord off.

Notes: it works with or without a webhook target URL. `DISCORD_INCLUDE_SNIPPET=false` sends only sender and subject. Mentions and link previews are disabled, and email text is escaped. Bad token, channel, or permissions (400/401/403/404) fail without retrying; rate limits and 5xx retry with backoff. Only mail that arrives after you enable it is announced.

## Requirements

- Node.js 20+ (tested on 24)
- PostgreSQL 13+ (`gen_random_uuid()` is built in)
- Redis 6.2+

## Setup

```bash
npm install
cp .env.example .env
```

Fill `.env`. Generate secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" # TOKEN_ENCRYPTION_KEY
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"    # API_KEY
```

Start Postgres and Redis (Docker is optional; any reachable instances work):

```bash
docker compose up -d
npm run migrate
npm run dev
```

`npm run dev` runs the API, workers, and scheduler in one process. `PROCESS_ROLE=api` and `PROCESS_ROLE=worker` split them; both roles need the database, Redis, Google, and Pub/Sub settings.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | API + workers + scheduler with watch mode |
| `npm run dev:worker` | Worker + scheduler only |
| `npm run build` | TypeScript build to `dist/` |
| `npm start` | Run the built app (all roles unless `PROCESS_ROLE` is set) |
| `npm run start:deploy` | Run migrations, then the built app (used by Railpack) |
| `npm run start:worker` | Run the built worker process |
| `npm run migrate` | Apply `migrations/*.sql` in order (dev, via `tsx`) |
| `npm run migrate:prod` | Apply migrations with the compiled runner |
| `npm test` | Vitest suite; no Postgres/Redis required |
| `npx vitest run tests/app.test.ts` | Run one test file |
| `npx vitest run -t "queues a sync"` | Run tests matching a name |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run check` | Typecheck then tests |

## Deploy on a VPS (Docker)

`docker-compose.prod.yml` runs Postgres, Redis, the API, the worker, and Caddy for automatic HTTPS. Only Caddy publishes ports; Postgres and Redis stay on an internal network and are never exposed.

You need a VPS with Docker Engine + Compose v2, a DNS `A`/`AAAA` record for `DOMAIN` pointing at the VPS, and inbound TCP 80/443 allowed (443/UDP optional for HTTP/3).

### First deploy

```bash
# On the VPS
git clone <your-repo-url> gmail-webhook
cd gmail-webhook
```

If the project is not in git yet, copy it instead (the image is built on the VPS):

```bash
rsync -av --exclude node_modules --exclude dist --exclude .env \
  ./ user@your-vps:~/gmail-webhook/
```

Then configure it:

```bash
cd gmail-webhook
cp .env.production.example .env
chmod 600 .env
$EDITOR .env   # DOMAIN, passwords, API_KEY, TOKEN_ENCRYPTION_KEY, Google/Pub/Sub
```

Generate the secrets (URL-safe, so they are safe inside `DATABASE_URL`/`REDIS_URL`):

```bash
openssl rand -hex 24   # POSTGRES_PASSWORD
openssl rand -hex 24   # REDIS_PASSWORD
openssl rand -hex 32   # API_KEY
openssl rand -base64 32 # TOKEN_ENCRYPTION_KEY
```

Apply the schema, then start the stack:

```bash
docker compose -f docker-compose.prod.yml --profile tools run --rm migrate
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps
```

The first `migrate` run builds the image, waits for Postgres and Redis, applies `migrations/*.sql`, and exits. Caddy obtains a TLS certificate on first request, so DNS must already resolve to the VPS.

Verify:

```bash
curl -fsS "https://$DOMAIN/health"   # {"status":"ok"}
curl -i "https://$DOMAIN/mailboxes"  # 401 without the API key
```

### Google Cloud wiring for the deployed host

- OAuth client redirect URI: `https://<DOMAIN>/auth/google/callback`
- Pub/Sub push endpoint: `https://<DOMAIN>/webhook/gmail`
- OIDC audience on the push subscription: `https://<DOMAIN>/webhook/gmail`
- `PUBSUB_SERVICE_ACCOUNT`: the service account attached to that push subscription

Then authorize a mailbox from your machine:

```bash
curl -H "x-api-key: $API_KEY" -L "https://<DOMAIN>/auth/google"
```

### Day-to-day

```bash
# Logs and status
docker compose -f docker-compose.prod.yml logs -f api worker caddy
docker compose -f docker-compose.prod.yml ps

# Deploy new code
git pull
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml --profile tools run --rm migrate
docker compose -f docker-compose.prod.yml up -d

# Postgres backup
docker compose -f docker-compose.prod.yml exec -T postgres \
  sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip > "backup-$(date +%F).sql.gz"
```

CPUs/disk are small: the stack idles at a few hundred MB. Keep one worker replica; it owns the cron schedules.

### Notes

- Compose derives `DATABASE_URL`, `REDIS_URL`, `GOOGLE_REDIRECT_URI`, and `PUBSUB_AUDIENCE` from `DOMAIN`/`POSTGRES_*`/`REDIS_PASSWORD`. Change the domain in `.env`, not inside the compose file.
- `TOKEN_ENCRYPTION_KEY` must never change after the first mailbox is connected. It decrypts refresh tokens and derives every webhook signing secret. Back it up with `POSTGRES_PASSWORD`.
- If you already run a reverse proxy (nginx, Traefik), remove the `caddy` service and the `edge` network, and either attach `api` to the proxy's network or publish `127.0.0.1:3000:3000`. Pub/Sub still needs a public HTTPS URL.
- Firewall: allow 22, 80, 443; do not publish 3000/5432/6379.

## Deploy on Dokploy (Cloudflare DNS)

`docker-compose.dokploy.yml` is the same stack without Caddy: Dokploy's Traefik terminates TLS and routes the domain. Postgres and Redis are still containers with named volumes, so Dokploy's Volume Backups can snapshot them.

Differences from the VPS file:

- No `caddy` service, no published ports, no custom networks. Add the domain in Dokploy and it injects the Traefik labels plus its network.
- Migrations run on start (`node dist/scripts/migrate.js && node dist/server.js`). The advisory lock makes it safe when `api` and `worker` restart together.
- Postgres/Redis are not published, so they are only reachable inside the compose project.

### Create the service

1. **Create → Compose**, source: your Git repo. Compose Path: `./docker-compose.dokploy.yml`. Compose Type: Docker Compose.
2. **Environment** tab: paste `.env.production.example` and fill it in. Dokploy writes these to a `.env` next to the compose file, which the file loads via `env_file`. `DOMAIN=gmail-events.example.com` (hostname only) is required; `GOOGLE_REDIRECT_URI` and `PUBSUB_AUDIENCE` are derived from it.
3. **Domains** tab: Add Domain → host `gmail-events.example.com`, service `api`, container port `3000`, HTTPS on, Let's Encrypt. Ports 80/443 on the VPS must be reachable by Traefik.
4. Deploy. Then verify:

   ```bash
   curl -fsS https://gmail-events.example.com/health   # {"status":"ok"}
   ```

5. Wire Google Cloud exactly as in [Google Cloud wiring](#google-cloud-wiring-for-the-deployed-host). The OAuth redirect URI and the Pub/Sub push endpoint/OIDC audience are `https://<DOMAIN>/...`.

Keep `worker` at one replica: it owns the cron schedules (watch renewal, fallback sync, delivery sweep).

### Cloudflare settings that matter

Cloudflare only fronts Traefik here; the origin still serves the real certificate.

- **SSL/TLS mode: Full (strict).** Not Flexible — Traefik redirects HTTP to HTTPS, so Flexible loops and the OAuth callback fails. Also turn off "Automatic HTTPS Rewrites" only if you see mixed-content noise; it does not matter for API traffic.
- **First certificate.** Traefik solves the HTTP-01 challenge on port 80. If the record is proxied and "Always Use HTTPS" is on, Cloudflare answers the challenge with a redirect before Traefik ever sees it. Either add the record as **DNS only** (grey cloud), deploy, confirm `https://<DOMAIN>/health` works, then switch to **Proxied** — or keep it proxied and turn "Always Use HTTPS" off until the certificate exists.
- **Do not challenge Pub/Sub.** Bot Fight Mode, "Under Attack Mode", and WAF managed challenges return an HTML page instead of a `204`, so Pub/Sub retries forever. Disable Bot Fight Mode for the zone or add a WAF *skip* rule for path `/webhook/gmail` (also `/auth/` and `/health`).
- **No Cloudflare Access** on `/webhook/gmail` or `/auth/google/callback`; Google cannot complete an interactive login.
- Cloudflare does not modify the POST body, so OIDC signature checks and HMAC signing over `rawBody` still work. The 100 s proxy timeout is irrelevant: the webhook acks in under 2 s.
- With the record proxied, you can restrict inbound 80/443 on the VPS to Cloudflare's published IP ranges. If you use a **Cloudflare Tunnel** instead, remove the `expose` from `api` and point the tunnel at `api:3000`; nothing else changes.

### Backups

Enable **Volume Backups** for `postgres-data` (destination: S3/R2). `redis-data` holds only queues — losing it drops in-flight jobs, and Pub/Sub plus the fallback sync and delivery sweep re-enqueue from Postgres. Back up `TOKEN_ENCRYPTION_KEY` with the database: it decrypts every refresh token and derives the webhook signing secrets.

## Deploy with Railpack (Railway)

Railpack builds this repo without a Dockerfile: it detects Node, runs `npm run build`, and starts the app from `railpack.json`. It is a *builder*, not a host — use it on Railway (native) or another Railpack-enabled platform. On a bare VPS, Railpack only replaces `docker build`; you still need a container runtime, Postgres, Redis, and TLS, so `docker-compose.prod.yml` is simpler there.

What changes compared with the VPS stack:

- Caddy is not used; the platform terminates TLS and gives you an HTTPS domain.
- Postgres and Redis are managed services (Railway plugins, Neon, Upstash), not containers.
- `railpack.json` pins Node 24 and starts with `npm run start:deploy`, which applies migrations before booting. The migration runner takes a Postgres advisory lock, so several replicas can start at once.

### Steps (Railway)

1. Create a project from this repo. Railway uses a Dockerfile when it finds one, so in the service's **Settings → Build**, set the builder to **Railpack**.
2. Add a Postgres and a Redis service. On the app service, add reference variables:
   - `DATABASE_URL=${{Postgres.DATABASE_URL}}`
   - `REDIS_URL=${{Redis.REDIS_URL}}`
3. Generate a public domain and make its target port match `PORT`.
4. Set the app variables:

   ```dotenv
   PORT=3000
   PROCESS_ROLE=all
   API_KEY=<openssl rand -hex 32>
   TOKEN_ENCRYPTION_KEY=<openssl rand -base64 32>
   DEFAULT_OWNER_ID=default

   GOOGLE_CLIENT_ID=...
   GOOGLE_CLIENT_SECRET=...
   GOOGLE_REDIRECT_URI=https://<app>.up.railway.app/auth/google/callback

   PUBSUB_TOPIC=projects/<project>/topics/<topic>
   PUBSUB_VERIFY=true
   PUBSUB_AUDIENCE=https://<app>.up.railway.app/webhook/gmail
   PUBSUB_SERVICE_ACCOUNT=pubsub-push@<project>.iam.gserviceaccount.com
   ```

   Do not set `NODE_ENV`; Railpack sets it to `production`. The app refuses `PUBSUB_VERIFY=false` there.

5. Set the healthcheck path to `/health`, deploy, then wire the Google OAuth redirect URI and Pub/Sub push endpoint to the Railway domain.

`PROCESS_ROLE=all` runs API, worker, and scheduler in one service. To split them, duplicate the service from the same repo, give the copy `PROCESS_ROLE=worker`, and do not attach a public domain. If your platform has a pre-deploy/release command, you can run `node dist/scripts/migrate.js` there and set the start command back to `npm start`.

Note: the Dockerfile is still used for the VPS stack; Railpack ignores it once the builder is set to Railpack.

## Google and Pub/Sub setup

1. Enable the Gmail API in Google Cloud.
2. Configure the OAuth consent screen with the `https://www.googleapis.com/auth/gmail.readonly` scope and add test users. While the app is in Testing status, refresh tokens expire after 7 days; users must reconnect.
3. Create a Web application OAuth client. Set its redirect URI to `https://<DOMAIN>/auth/google/callback` (compose derives `GOOGLE_REDIRECT_URI` from `DOMAIN`).
4. Create a Pub/Sub topic. Grant `roles/pubsub.publisher` on it to `gmail-api-push@system.gserviceaccount.com`.
5. Create a push subscription to `https://<your-host>/webhook/gmail` with OIDC authentication. Use the same audience as `PUBSUB_AUDIENCE` and the service account in `PUBSUB_SERVICE_ACCOUNT`.
6. Set `PUBSUB_TOPIC` to the full `projects/<project>/topics/<topic>` name.
7. Authorize a mailbox (the OAuth start route needs the API key header):
   ```bash
   curl -H "x-api-key: $API_KEY" -L "https://<your-host>/auth/google"
   ```
8. Set its target URL:
   ```bash
   curl -X PATCH "https://<your-host>/mailboxes/<id>" \
     -H "x-api-key: $API_KEY" -H "content-type: application/json" \
     -d '{"targetUrl":"https://example.com/gmail-events"}'
   ```
   The response includes `webhookSecret`, used to verify signatures.

## API

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `GET /health` | none | DB and Redis health |
| `GET /auth/google` | API key | Redirect to Google OAuth |
| `GET /auth/google/callback` | signed state | Save tokens, start watch, queue initial sync |
| `POST /webhook/gmail` | Pub/Sub OIDC JWT | Queue a sync; always acks unknown mailboxes |
| `GET /mailboxes` | API key | List mailboxes (tokens omitted) |
| `PATCH /mailboxes/:id` | API key | Set `targetUrl` (`null` disables) |
| `DELETE /mailboxes/:id` | API key | Stop watch, revoke token, delete mailbox and data |
| `POST /deliveries/:id/retry` | API key | Re-enqueue a delivery |

Send the API key as `x-api-key: <key>` or `Authorization: Bearer <key>`.

## Forwarded events

Each delivery is a JSON `POST`:

```json
{
  "event": "message.received",
  "deliveryId": "…",
  "mailbox": { "id": "…", "email": "user@example.com" },
  "message": {
    "id": "gmail-message-id",
    "sender": "Alice <alice@example.com>",
    "subject": "Hello",
    "snippet": "…",
    "receivedAt": "2026-12-06T10:00:00.000Z"
  }
}
```

Headers: `x-webhook-id`, `x-webhook-timestamp` (Unix seconds), and `x-webhook-signature: sha256=<hex>`. The signature is HMAC-SHA256 over `` `${timestamp}.${rawBody}` `` using the mailbox's `webhookSecret`.

```js
const expected = `sha256=${createHmac('sha256', secret)
  .update(`${timestamp}.${rawBody}`)
  .digest('hex')}`;
```

Verify against the raw request body before JSON parsing, and reject stale timestamps.

## Invariants and gotchas

- The push handler acknowledges only after the sync job is queued, so Pub/Sub retries a `5xx` but not a duplicate message.
- `messages` is unique on `(mailbox_id, gmail_message_id)`; forwarding is at-least-once, not exactly-once.
- A Gmail `404` from `history.list` triggers a fallback `messages.list` since `last_synced_at`; the profile `historyId` is read before listing so messages arriving mid-resync are replayed and deduplicated.
- `SYNC_CONCURRENCY` controls how many mailboxes sync in parallel. The stable `sync:<mailboxId>` job id guarantees one sync per mailbox at a time.
- Keep `TOKEN_ENCRYPTION_KEY` stable. The per-mailbox webhook secret is derived from it; rotating the key changes all signing secrets and makes stored refresh tokens unreadable.
- Target URLs must be public HTTPS. They are checked when set and again before each send; redirects are not followed.
- `PUBSUB_VERIFY=false` disables JWT verification and is rejected in production. Use it only for local testing.
- The process is single-owner: `DEFAULT_OWNER_ID` owns all mailboxes. Multi-user support is out of scope for v1.

## Assumptions / not implemented

- Metadata only: no bodies, attachments, sending, or deleting mail.
- No web dashboard, automatic retention job, or rate limiting. Disconnecting a mailbox deletes its messages and deliveries via cascade.
- Google verification for public launch is out of scope.
