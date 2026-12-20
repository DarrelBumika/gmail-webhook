import express, {
  type ErrorRequestHandler,
  type Express,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { TokenCipher } from './crypto';
import type { Config } from './config';
import type { RuntimeConfigProvider } from './runtime-config';
import type { Db } from './db';
import { NotConfiguredError } from './errors';
import { createConfigApi } from './services/config-api';
import { applyConfigPatch } from './services/config-store';
import type { AiClient } from './services/ai';
import type { AiBudgetStore } from './services/ai-budget';
import type { DiscordClient } from './services/discord';
import type { GmailGateway } from './gmail/client';
import type { Logger } from './logger';
import { enqueueSync, type Queues } from './queues';
import { requireAuth } from './security/auth';
import { createOAuthState, verifyOAuthState } from './security/state';
import {
  createSessionToken,
  readCookie,
  revokeSessionToken,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
  verifySessionToken,
} from './security/session';
import type { ThrottleStore } from './security/throttle';
import type { PubSubVerifier } from './security/pubsub';
import type { LookupHost } from './security/outbound';
import { retryDelivery } from './services/deliveries';
import {
  deleteMailbox,
  getMailboxByEmail,
  getMailboxById,
  listMailboxes,
  toPublicMailbox,
  upsertMailbox,
} from './services/mailboxes';
import {
  getDeliveryDetail,
  getStats,
  listDeliveries,
  listMessages,
} from './services/messages';
import { readSettings, updateSettings } from './services/settings';

export interface AppDeps {
  config: Config;
  runtime: RuntimeConfigProvider;
  db: Db;
  queues: Queues;
  gmail: GmailGateway;
  ai: AiClient;
  aiBudget: AiBudgetStore;
  discord: DiscordClient;
  cipher: TokenCipher;
  pubsubVerifier: PubSubVerifier;
  logger: Logger;
  stateKey: Buffer;
  throttle: ThrottleStore;
  healthCheck?: () => Promise<void>;
  lookupHost?: LookupHost;
}

const pubSubEnvelope = z.object({
  message: z.object({ data: z.string().min(1) }),
});

const pubSubData = z.object({
  emailAddress: z.string().email(),
  historyId: z.coerce.string(),
});

const idParam = z.object({ id: z.string().uuid() });

const paginationQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const deliveryQuery = paginationQuery.extend({
  status: z.enum(['pending', 'delivered', 'failed', 'skipped']).optional(),
});

const channelId = z.string().regex(/^\d{5,32}$/);

const settingsBody = z.object({
  systemPrompt: z.string().min(1).max(20_000),
  userPromptTemplate: z.string().min(1).max(20_000),
  model: z.string().trim().min(1).max(200).nullable(),
  temperature: z.coerce.number().min(0).max(2),
  discordChannelId: channelId.nullable(),
  enabled: z.boolean(),
});

const aiTestBody = z.object({
  sender: z.string().max(500).default('Alice <alice@example.com>'),
  subject: z.string().max(500).default('Invoice for last month'),
  body: z.string().min(1).max(20_000),
});

export function createApp(deps: AppDeps): Express {
  const app = express();
  const auth = requireAuth(deps.config, deps.throttle);
  const ownerId = deps.config.DEFAULT_OWNER_ID;

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(express.json({ limit: '256kb' }));
  app.use(
    pinoHttp({
      logger: deps.logger,
      autoLogging: {
        ignore: (req) =>
          (req.url ?? '').startsWith('/auth/google/callback'),
      },
    }),
  );

  const oauthResult = async (
    req: Request,
    res: Response,
    status: number,
    body: Record<string, unknown>,
  ): Promise<void> => {
    const runtime = await deps.runtime.get();
    const dashboardUrl =
      runtime.dashboardUrl ??
      `${req.protocol}://${req.get('host') ?? 'localhost'}/dashboard`;
    const url = new URL(dashboardUrl);
    if (status >= 400) {
      url.searchParams.set('error', String(body.error ?? 'oauth_failed'));
    } else {
      const mailbox = body.mailbox as { email?: string } | undefined;
      if (mailbox?.email) url.searchParams.set('connected', mailbox.email);
    }
    res.redirect(url.toString());
  };

  app.get('/health', async (_req, res) => {
    try {
      if (deps.healthCheck) await deps.healthCheck();
      else await deps.db.query('select 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'unhealthy' });
    }
  });

  app.get('/auth/google', auth, async (_req, res) => {
    const runtime = await deps.runtime.get();
    if (!runtime.google.configured) {
      res.status(503).json({
        error: 'not_configured',
        section: 'google',
        message:
          'Google OAuth is not configured. Add your client ID and secret in Settings → Google & Pub/Sub.',
      });
      return;
    }
    const state = createOAuthState(deps.stateKey, ownerId);
    res.redirect(await deps.gmail.createAuthUrl(state));
  });

  app.get('/auth/google/callback', async (req, res) => {
    const query = req.query as Record<string, string | undefined>;
    if (query.error) {
      await oauthResult(req, res, 400, {
        error: 'oauth_denied',
        detail: query.error,
      });
      return;
    }
    if (!query.code || !query.state) {
      await oauthResult(req, res, 400, { error: 'missing_code_or_state' });
      return;
    }

    let stateOwner: string;
    try {
      stateOwner = verifyOAuthState(deps.stateKey, query.state).ownerId;
    } catch {
      await oauthResult(req, res, 400, { error: 'invalid_state' });
      return;
    }

    const runtime = await deps.runtime.get();
    if (!runtime.google.configured) {
      await oauthResult(req, res, 400, {
        error: 'not_configured_google',
        detail: 'Google OAuth is not configured',
      });
      return;
    }
    const topic = runtime.pubsub.topic;
    if (!topic) {
      await oauthResult(req, res, 400, {
        error: 'not_configured_pubsub',
        detail: 'Pub/Sub topic is not configured',
      });
      return;
    }

    let tokens;
    try {
      tokens = await deps.gmail.exchangeCode(query.code);
    } catch (error) {
      deps.logger.warn({ err: error }, 'OAuth code exchange failed');
      await oauthResult(req, res, 400, { error: 'oauth_exchange_failed' });
      return;
    }

    let mailbox;
    try {
      const profile = await deps.gmail.getProfile(tokens.refreshToken);
      const watch = await deps.gmail.watch(tokens.refreshToken, topic);
      mailbox = await upsertMailbox(deps.db, {
        ownerId: stateOwner,
        email: profile.email,
        encryptedRefreshToken: deps.cipher.encrypt(tokens.refreshToken),
        historyId: profile.historyId,
        watchExpiresAt: watch.expiration,
      });
      await enqueueSync(deps.queues, mailbox.id, 'manual');
    } catch (error) {
      deps.logger.warn({ err: error }, 'OAuth mailbox setup failed');
      await oauthResult(req, res, 400, {
        error: 'oauth_setup_failed',
        detail: 'Mailbox setup failed',
      });
      return;
    }

    await oauthResult(req, res, 200, {
      mailbox: toPublicMailbox(mailbox),
    });
  });

  const dashboardPassword = deps.config.DASHBOARD_PASSWORD;
  const sessionSecret = deps.config.DASHBOARD_SESSION_SECRET;

  const passwordMatches = (input: string, expected: string): boolean => {
    const digest = (value: string) =>
      createHash('sha256').update(value).digest();
    return timingSafeEqual(digest(input), digest(expected));
  };

  app.post('/dashboard/api/login', async (req, res) => {
    if (!dashboardPassword || !sessionSecret) {
      res.status(503).json({ error: 'not_configured' });
      return;
    }

    const throttleKey = `login:${req.ip ?? 'unknown'}`;
    if (await deps.throttle.isThrottled(throttleKey)) {
      res.status(429).json({ error: 'throttled' });
      return;
    }

    const body = req.body as { password?: unknown } | undefined;
    const password = typeof body?.password === 'string' ? body.password : '';

    if (!passwordMatches(password, dashboardPassword)) {
      await deps.throttle.recordFailure(throttleKey);
      res.status(401).json({ error: 'invalid_password' });
      return;
    }

    await deps.throttle.clearFailures(throttleKey);
    res.cookie(
      SESSION_COOKIE_NAME,
      createSessionToken(sessionSecret, SESSION_MAX_AGE_SECONDS),
      {
        httpOnly: true,
        sameSite: 'lax',
        secure: deps.config.NODE_ENV === 'production',
        path: '/',
        maxAge: SESSION_MAX_AGE_SECONDS * 1000,
      },
    );
    res.json({ ok: true });
  });

  app.get('/dashboard/api/session', (req, res) => {
    res.json({
      authenticated: Boolean(
        sessionSecret &&
          verifySessionToken(
            sessionSecret,
            readCookie(req.header('cookie'), SESSION_COOKIE_NAME),
          ),
      ),
    });
  });

  app.post('/dashboard/api/logout', (req, res) => {
    revokeSessionToken(
      readCookie(req.header('cookie'), SESSION_COOKIE_NAME),
    );
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    res.status(204).end();
  });

  app.use(
    '/dashboard/api/config',
    auth,
    createConfigApi({
      db: deps.db,
      runtime: deps.runtime,
      gmail: deps.gmail,
      cipher: deps.cipher,
      logger: deps.logger,
      ownerId,
      lookupHost: deps.lookupHost,
    }),
  );

  app.use('/dashboard/api', (_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  // The dashboard is a static Vite build. DASHBOARD_DIST points at it in the
  // Docker image; a local `npm run dashboard:build` writes to dashboard/dist.
  const dashboardDist = path.resolve(
    deps.config.DASHBOARD_DIST ?? path.join(process.cwd(), 'dashboard', 'dist'),
  );
  const dashboardIndex = path.join(dashboardDist, 'index.html');

  if (existsSync(dashboardIndex)) {
    app.use(
      '/dashboard',
      express.static(dashboardDist, {
        index: 'index.html',
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html')) {
            res.setHeader('cache-control', 'no-store');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader(
              'cache-control',
              'public, max-age=31536000, immutable',
            );
          }
        },
      }),
    );

    app.use('/dashboard', (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        next();
        return;
      }
      res.sendFile(dashboardIndex);
    });
  }

  app.post('/webhook/gmail', async (req, res) => {
    const runtime = await deps.runtime.get();
    if (runtime.pubsub.verify && !runtime.pubsub.configured) {
      res.status(503).json({
        error: 'not_configured',
        section: 'pubsub',
        message:
          'Pub/Sub verification is enabled but the topic, audience, or push service account is not configured.',
      });
      return;
    }

    const verified = await deps.pubsubVerifier.verify(
      req.header('authorization'),
    );
    if (!verified) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }

    const envelope = pubSubEnvelope.safeParse(req.body);
    if (!envelope.success) {
      deps.logger.warn({ issues: envelope.error.issues }, 'dropped invalid envelope');
      res.status(204).end();
      return;
    }

    let data: unknown;
    try {
      data = JSON.parse(
        Buffer.from(envelope.data.message.data, 'base64url').toString('utf8'),
      );
    } catch {
      deps.logger.warn('dropped non-JSON Pub/Sub data');
      res.status(204).end();
      return;
    }

    const parsed = pubSubData.safeParse(data);
    if (!parsed.success) {
      deps.logger.warn({ issues: parsed.error.issues }, 'dropped invalid Gmail payload');
      res.status(204).end();
      return;
    }

    try {
      const mailbox = await getMailboxByEmail(
        deps.db,
        ownerId,
        parsed.data.emailAddress,
      );
      if (!mailbox || mailbox.status !== 'active') {
        res.status(204).end();
        return;
      }

      await enqueueSync(deps.queues, mailbox.id, 'push');
      res.status(204).end();
    } catch (error) {
      deps.logger.error({ err: error }, 'webhook failed');
      res.status(500).json({ error: 'internal_error' });
    }
  });

  app.get('/mailboxes', auth, async (_req, res) => {
    res.json({ mailboxes: await listMailboxes(deps.db, ownerId) });
  });

  app.post('/mailboxes/:id/resync', auth, async (req, res) => {
    const parsedId = idParam.safeParse(req.params);
    if (!parsedId.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }

    const mailbox = await getMailboxById(deps.db, ownerId, parsedId.data.id);
    if (!mailbox) {
      res.status(404).json({ error: 'not_found' });
      return;
    }

    await enqueueSync(deps.queues, mailbox.id, 'manual');
    res.status(202).json({ status: 'queued' });
  });

  app.delete('/mailboxes/:id', auth, async (req, res) => {
    const parsedId = idParam.safeParse(req.params);
    if (!parsedId.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }

    const mailbox = await getMailboxById(deps.db, ownerId, parsedId.data.id);
    if (!mailbox) {
      res.status(404).json({ error: 'not_found' });
      return;
    }

    try {
      const refreshToken = deps.cipher.decrypt(mailbox.encrypted_refresh_token);
      const results = await Promise.allSettled([
        deps.gmail.stopWatch(refreshToken),
        deps.gmail.revokeToken(refreshToken),
      ]);
      for (const result of results) {
        if (result.status === 'rejected') {
          deps.logger.warn(
            { err: result.reason, mailboxId: mailbox.id },
            'Gmail cleanup failed during disconnect',
          );
        }
      }
    } catch (error) {
      deps.logger.warn(
        { err: error, mailboxId: mailbox.id },
        'could not decrypt token during disconnect; deleting mailbox anyway',
      );
    }

    await deleteMailbox(deps.db, ownerId, mailbox.id);
    res.status(204).end();
  });

  app.get('/stats', auth, async (_req, res) => {
    const [stats, deliveryJobs, syncJobs, aiUsedToday, runtime] = await Promise.all([
      getStats(deps.db, ownerId),
      deps.queues.delivery.getJobCounts('waiting', 'active', 'delayed', 'failed'),
      deps.queues.sync.getJobCounts('waiting', 'active', 'delayed', 'failed'),
      deps.aiBudget.usedToday(),
      deps.runtime.get(),
    ]);

    res.json({
      ...stats,
      aiBudget: {
        usedToday: aiUsedToday,
        dailyCap: runtime.ai.dailyCap,
      },
      queues: { delivery: deliveryJobs, sync: syncJobs },
    });
  });

  app.get('/messages', auth, async (req, res) => {
    const parsed = paginationQuery.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    res.json(await listMessages(deps.db, ownerId, parsed.data));
  });

  app.get('/deliveries', auth, async (req, res) => {
    const parsed = deliveryQuery.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    res.json(await listDeliveries(deps.db, ownerId, parsed.data));
  });

  app.get('/deliveries/:id', auth, async (req, res) => {
    const parsedId = idParam.safeParse(req.params);
    if (!parsedId.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }

    const delivery = await getDeliveryDetail(deps.db, ownerId, parsedId.data.id);
    if (!delivery) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    res.json({ delivery });
  });

  app.post('/deliveries/:id/retry', auth, async (req, res) => {
    const parsedId = idParam.safeParse(req.params);
    if (!parsedId.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }

    const retried = await retryDelivery(
      deps.db,
      deps.queues,
      ownerId,
      parsedId.data.id,
    );
    if (!retried) {
      res.status(404).json({ error: 'not_found' });
      return;
    }

    res.status(202).json({ status: 'pending' });
  });

  app.get('/settings', auth, async (_req, res) => {
    const [settings, runtime] = await Promise.all([
      readSettings(deps.db),
      deps.runtime.get(),
    ]);
    res.json({
      settings: {
        ...settings,
        model: runtime.ai.model ?? '',
        discordChannelId: runtime.discord.channelId ?? '',
      },
    });
  });

  app.put('/settings', auth, async (req, res) => {
    const parsed = settingsBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request', issues: parsed.error.issues });
      return;
    }

    const settings = await updateSettings(deps.db, {
      systemPrompt: parsed.data.systemPrompt,
      userPromptTemplate: parsed.data.userPromptTemplate,
      temperature: parsed.data.temperature,
      enabled: parsed.data.enabled,
    });
    const { config } = await applyConfigPatch(
      {
        db: deps.db,
        runtime: deps.runtime,
        gmail: deps.gmail,
        cipher: deps.cipher,
        logger: deps.logger,
        ownerId: deps.config.DEFAULT_OWNER_ID,
      },
      {
        aiModel: parsed.data.model ?? null,
        discordChannelId: parsed.data.discordChannelId ?? null,
      },
    );
    res.json({
      settings: {
        ...settings,
        model: config.sections.ai.model.value ?? '',
        discordChannelId: config.sections.discord.channelId.value ?? '',
      },
    });
  });

  app.post('/ai/test', auth, async (req, res) => {
    const parsed = aiTestBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }

    const settings = await readSettings(deps.db);
    try {
      const decision = await deps.ai.analyze(
        {
          mailbox: 'test@example.com',
          sender: parsed.data.sender,
          subject: parsed.data.subject,
          receivedAt: new Date(),
          body: parsed.data.body,
        },
        settings,
      );
      res.json({
        decision: {
          notify: decision.notify,
          message: decision.message,
          reason: decision.reason,
        },
      });
    } catch (error) {
      if (error instanceof NotConfiguredError) {
        res.status(503).json({
          error: 'not_configured',
          section: 'ai',
          message: error.message,
        });
        return;
      }
      const detail = error instanceof Error ? error.message : String(error);
      deps.logger.warn({ err: error }, 'AI dry run failed');
      res.status(502).json({ error: 'ai_failed', detail });
    }
  });

  app.get('/discord/status', auth, async (_req, res) => {
    const runtime = await deps.runtime.get();
    if (!runtime.discord.configured) {
      res.status(503).json({
        error: 'not_configured',
        section: 'discord',
        message:
          'Discord is not configured. Add a bot token and channel in Settings → Discord.',
      });
      return;
    }
    try {
      const [bot, channel] = await Promise.all([
        deps.discord.getBot(),
        deps.discord.getChannel(runtime.discord.channelId!),
      ]);
      res.json({
        ok: true,
        channelId: runtime.discord.channelId,
        bot,
        channel,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      res.json({
        ok: false,
        channelId: runtime.discord.channelId,
        detail,
      });
    }
  });

  app.post('/discord/test', auth, async (_req, res) => {
    const runtime = await deps.runtime.get();
    if (!runtime.discord.configured) {
      res.status(503).json({
        error: 'not_configured',
        section: 'discord',
        message:
          'Discord is not configured. Add a bot token and channel in Settings → Discord.',
      });
      return;
    }
    try {
      const messageId = await deps.discord.post(
        runtime.discord.channelId!,
        'Gmail → Discord bridge test message. Delivery is configured correctly.',
      );
      res.json({ ok: true, messageId });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      deps.logger.warn({ err: error }, 'Discord test message failed');
      res.status(502).json({ ok: false, detail });
    }
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
    const candidate = error as { type?: string; status?: number };
    if (candidate.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'invalid_json' });
      return;
    }
    if (candidate.type === 'entity.too.large') {
      res.status(413).json({ error: 'payload_too_large' });
      return;
    }
    deps.logger.error({ err: error }, 'request failed');
    res.status(500).json({ error: 'internal_server_error' });
  };
  app.use(errorHandler);

  return app;
}
