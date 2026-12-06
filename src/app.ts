import express, {
  type ErrorRequestHandler,
  type Express,
} from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import { z } from 'zod';
import { deriveWebhookSecret, type TokenCipher } from './crypto';
import type { Config } from './config';
import type { Db } from './db';
import type { GmailGateway } from './gmail/client';
import type { Logger } from './logger';
import { enqueueSync, type Queues } from './queues';
import { requireApiKey } from './security/apiKey';
import { createOAuthState, verifyOAuthState } from './security/state';
import type { PubSubVerifier } from './security/pubsub';
import { assertPublicHttpsUrl } from './security/url';
import { retryDelivery } from './services/delivery';
import {
  deleteMailbox,
  getMailboxByEmail,
  getMailboxById,
  listMailboxes,
  toPublicMailbox,
  updateTargetUrl,
  upsertMailbox,
} from './services/mailboxes';

export interface AppDeps {
  config: Config;
  db: Db;
  queues: Queues;
  gmail: GmailGateway;
  cipher: TokenCipher;
  pubsubVerifier: PubSubVerifier;
  logger: Logger;
  stateKey: Buffer;
  webhookSecretKey: Buffer;
  healthCheck?: () => Promise<void>;
}

const pubSubEnvelope = z.object({
  message: z.object({ data: z.string().min(1) }),
});

const pubSubData = z.object({
  emailAddress: z.string().email(),
  historyId: z.string().min(1),
});

const targetUrlBody = z.object({
  targetUrl: z.string().min(1).nullable(),
});

const idParam = z.object({ id: z.string().uuid() });

export function createApp(deps: AppDeps): Express {
  const app = express();
  const apiKey = requireApiKey(deps.config.API_KEY);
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

  app.get('/health', async (_req, res) => {
    try {
      if (deps.healthCheck) await deps.healthCheck();
      else await deps.db.query('select 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'unhealthy' });
    }
  });

  app.get('/auth/google', apiKey, (_req, res) => {
    const state = createOAuthState(deps.stateKey, ownerId);
    res.redirect(deps.gmail.createAuthUrl(state));
  });

  app.get('/auth/google/callback', async (req, res) => {
    const query = req.query as Record<string, string | undefined>;
    if (query.error) {
      res.status(400).json({ error: 'oauth_denied', detail: query.error });
      return;
    }
    if (!query.code || !query.state) {
      res.status(400).json({ error: 'missing_code_or_state' });
      return;
    }

    let stateOwner: string;
    try {
      stateOwner = verifyOAuthState(deps.stateKey, query.state).ownerId;
    } catch {
      res.status(400).json({ error: 'invalid_state' });
      return;
    }

    let tokens;
    try {
      tokens = await deps.gmail.exchangeCode(query.code);
    } catch (error) {
      deps.logger.warn({ err: error }, 'OAuth code exchange failed');
      res.status(400).json({ error: 'oauth_exchange_failed' });
      return;
    }

    const profile = await deps.gmail.getProfile(tokens.refreshToken);
    const watch = await deps.gmail.watch(
      tokens.refreshToken,
      deps.config.PUBSUB_TOPIC,
    );

    const mailbox = await upsertMailbox(deps.db, {
      ownerId: stateOwner,
      email: profile.email,
      encryptedRefreshToken: deps.cipher.encrypt(tokens.refreshToken),
      historyId: profile.historyId,
      watchExpiresAt: watch.expiration,
    });

    await enqueueSync(deps.queues, mailbox.id, 'manual');
    res.status(200).json({ mailbox: toPublicMailbox(mailbox) });
  });

  app.post('/webhook/gmail', async (req, res) => {
    const verified = await deps.pubsubVerifier.verify(
      req.header('authorization'),
    );
    if (!verified) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }

    // From here on the request is really from Pub/Sub.
    // Bad payloads can never succeed on retry, so ack (204) and drop them.
    const envelope = pubSubEnvelope.safeParse(req.body);
    if (!envelope.success) {
      console.warn('Dropped: invalid envelope', envelope.error.issues);
      res.status(204).end();
      return;
    }

    let data: unknown;
    try {
      data = JSON.parse(
        Buffer.from(envelope.data.message.data, 'base64url').toString('utf8'),
      );
    } catch {
      console.warn('Dropped: message.data is not JSON');
      res.status(204).end();
      return;
    }

    const parsed = pubSubData.safeParse(data);
    if (!parsed.success) {
      console.warn('Dropped: invalid Gmail payload', parsed.error.issues);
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
    } catch (err) {
      // Temporary failure (database or queue down): a retry can help.
      console.error('Webhook failed', err);
      res.status(500).json({ error: 'internal_error' });
    }
  });

  app.get('/mailboxes', apiKey, async (_req, res) => {
    res.json({ mailboxes: await listMailboxes(deps.db, ownerId) });
  });

  app.patch('/mailboxes/:id', apiKey, async (req, res) => {
    const parsedId = idParam.safeParse(req.params);
    const parsedBody = targetUrlBody.safeParse(req.body);
    if (!parsedId.success || !parsedBody.success) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }

    const targetUrl = parsedBody.data.targetUrl;
    if (targetUrl !== null) {
      try {
        await assertPublicHttpsUrl(targetUrl);
      } catch (error) {
        res.status(400).json({
          error: 'invalid_target_url',
          detail: error instanceof Error ? error.message : String(error),
        });
        return;
      }
    }

    const mailbox = await updateTargetUrl(
      deps.db,
      ownerId,
      parsedId.data.id,
      targetUrl,
    );
    if (!mailbox) {
      res.status(404).json({ error: 'not_found' });
      return;
    }

    res.json({
      mailbox,
      webhookSecret:
        mailbox.targetUrl === null
          ? null
          : deriveWebhookSecret(deps.webhookSecretKey, mailbox.id),
    });
  });

  app.delete('/mailboxes/:id', apiKey, async (req, res) => {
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

  app.post('/deliveries/:id/retry', apiKey, async (req, res) => {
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
