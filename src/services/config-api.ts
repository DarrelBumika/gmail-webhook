import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db';
import type { TokenCipher } from '../crypto';
import type { GmailGateway } from '../gmail/client';
import type { Logger } from '../logger';
import type {
  ConfigPatch,
  RuntimeConfig,
  RuntimeConfigProvider,
} from '../runtime-config';
import { applyRuntimeOverrides, staticRuntimeProvider } from '../runtime-config';
import { toConfigView } from '../config-view';
import { analyzeWithRuntime } from './ai';
import { createDiscordClient } from './discord';
import { readSettings } from './settings';
import { applyConfigPatch } from './config-store';
import { redactMessage, runtimeSecrets } from '../redact';
import {
  assertSafeOutboundUrl,
  UnsafeOutboundUrlError,
  type LookupHost,
} from '../security/outbound';

export interface ConfigApiDeps {
  db: Db;
  runtime: RuntimeConfigProvider;
  gmail: GmailGateway;
  cipher: TokenCipher;
  logger: Logger;
  ownerId: string;
  lookupHost?: LookupHost;
}

const httpUrl = z
  .string()
  .trim()
  .url()
  .refine((value) => /^https?:\/\//i.test(value), 'must be an http(s) URL');

const topicValue = z
  .string()
  .trim()
  .regex(/^projects\/[^/]+\/topics\/[^/]+$/, 'must be a full Pub/Sub topic name');

const channelValue = z
  .string()
  .trim()
  .regex(/^\d{5,32}$/, 'must be a Discord channel id');

const secretValue = z.string().trim().min(1).max(1000);

const configPatchSchema = z
  .object({
    googleClientId: z.string().trim().min(1).max(200).optional(),
    googleClientSecret: secretValue.optional(),
    clearGoogleClientSecret: z.boolean().optional(),
    pubsubTopic: topicValue.nullable().optional(),
    pubsubAudience: httpUrl.nullable().optional(),
    pubsubServiceAccount: z.string().trim().email().nullable().optional(),
    aiBaseUrl: httpUrl.optional(),
    aiApiKey: secretValue.optional(),
    clearAiApiKey: z.boolean().optional(),
    aiModel: z.string().trim().min(1).max(200).optional(),
    aiTimeoutMs: z.coerce.number().int().min(1000).max(600_000).optional(),
    aiDailyCap: z.coerce.number().int().min(0).max(100_000).optional(),
    discordBotToken: secretValue.optional(),
    clearDiscordBotToken: z.boolean().optional(),
    discordChannelId: channelValue.nullable().optional(),
    discordTimeoutMs: z.coerce.number().int().min(1000).max(600_000).optional(),
    discordMaxChunks: z.coerce.number().int().min(1).max(10).optional(),
    publicBaseUrl: httpUrl.nullable().optional(),
    messageBodyMaxChars: z.coerce.number().int().min(1000).max(200_000).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.clearGoogleClientSecret && value.googleClientSecret) {
      ctx.addIssue({
        code: 'custom',
        path: ['clearGoogleClientSecret'],
        message: 'choose either a new secret or clear, not both',
      });
    }
    if (value.clearAiApiKey && value.aiApiKey) {
      ctx.addIssue({
        code: 'custom',
        path: ['clearAiApiKey'],
        message: 'choose either a new key or clear, not both',
      });
    }
    if (value.clearDiscordBotToken && value.discordBotToken) {
      ctx.addIssue({
        code: 'custom',
        path: ['clearDiscordBotToken'],
        message: 'choose either a new token or clear, not both',
      });
    }
  });

const configTestBody = z.object({
  section: z.enum(['ai', 'discord', 'google']),
  overrides: configPatchSchema.optional(),
  sample: z
    .object({
      sender: z.string().max(500).default('Alice <alice@example.com>'),
      subject: z.string().max(500).default('Invoice for last month'),
      body: z
        .string()
        .min(1)
        .max(20_000)
        .default('Hi, your invoice is attached. Payment is due Friday.'),
    })
    .optional(),
});

export interface ConfigTestResult {
  ok: boolean;
  latencyMs?: number;
  decision?: { notify: boolean; message: string; reason: string };
  bot?: { id: string; username: string };
  channel?: { id: string; name: string };
  messageId?: string;
  checks?: { name: string; ok: boolean; detail?: string }[];
  values?: {
    publicBaseUrl: string | null;
    redirectUri: string | null;
    pushEndpoint: string | null;
    audience: string | null;
    topic: string | null;
    serviceAccount: string | null;
  };
  error?: string;
}

function issues(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.map((entry) => ({
    path: entry.path.join('.') || '(root)',
    message: entry.message,
  }));
}

function normalizePatch(patch: ConfigPatch): ConfigPatch {
  const result: ConfigPatch = { ...patch };
  if (typeof result.publicBaseUrl === 'string') {
    result.publicBaseUrl = new URL(result.publicBaseUrl).origin;
  }
  if (typeof result.aiBaseUrl === 'string') {
    // Providers like OpenAI (`/v1`) and OpenRouter (`/api/v1`) need their path kept.
    result.aiBaseUrl = result.aiBaseUrl.replace(/\/+$/, '');
  }
  return result;
}

function normalizedAiBaseUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.trim().replace(/\/+$/, '');
  return normalized || null;
}

function aiBaseUrlChanged(
  current: RuntimeConfig,
  patch: ConfigPatch,
): boolean {
  if (patch.aiBaseUrl === undefined) return false;
  return (
    normalizedAiBaseUrl(patch.aiBaseUrl) !==
    normalizedAiBaseUrl(current.ai.baseUrl)
  );
}

interface ConfigIssue {
  path: string;
  message: string;
}

function outboundErrorMessage(error: unknown): string {
  if (error instanceof UnsafeOutboundUrlError) return error.message;
  return 'AI base URL is not allowed';
}

async function validateAiPatch(
  current: RuntimeConfig,
  patch: ConfigPatch,
  options: {
    pathPrefix?: string;
    failOnLookupError: boolean;
    lookupHost?: LookupHost;
  },
): Promise<ConfigIssue[]> {
  if (patch.aiBaseUrl === undefined) return [];
  const prefix = options.pathPrefix ?? '';
  if (
    aiBaseUrlChanged(current, patch) &&
    !patch.aiApiKey &&
    !patch.clearAiApiKey
  ) {
    return [
      {
        path: `${prefix}aiApiKey`,
        message: 're-enter the AI API key when the base URL changes',
      },
    ];
  }
  try {
    await assertSafeOutboundUrl(patch.aiBaseUrl, {
      lookupHost: options.lookupHost,
      failOnLookupError: options.failOnLookupError,
    });
  } catch (error) {
    return [
      {
        path: `${prefix}aiBaseUrl`,
        message: outboundErrorMessage(error),
      },
    ];
  }
  return [];
}

function googleChecks(config: RuntimeConfig): ConfigTestResult['checks'] {
  return [
    {
      name: 'Google client id',
      ok: Boolean(config.google.clientId),
      detail: config.google.clientId ? undefined : 'missing',
    },
    {
      name: 'Google client secret',
      ok: Boolean(config.google.clientSecret),
      detail: config.google.clientSecret ? undefined : 'missing',
    },
    {
      name: 'OAuth redirect URI',
      ok: /^https?:\/\//i.test(config.google.redirectUri ?? ''),
      detail: config.google.redirectUri ?? undefined,
    },
    {
      name: 'Pub/Sub topic',
      ok: /^projects\/[^/]+\/topics\/[^/]+$/.test(config.pubsub.topic ?? ''),
      detail: config.pubsub.topic ?? undefined,
    },
    {
      name: 'Pub/Sub push endpoint',
      ok: /^https?:\/\//i.test(config.pubsub.pushEndpoint ?? ''),
      detail: config.pubsub.pushEndpoint ?? undefined,
    },
    {
      name: 'Pub/Sub audience',
      ok: /^https?:\/\//i.test(config.pubsub.audience ?? ''),
      detail: config.pubsub.audience ?? undefined,
    },
    {
      name: 'Push service account',
      ok: Boolean(config.pubsub.serviceAccount),
      detail: config.pubsub.serviceAccount ?? undefined,
    },
  ];
}

async function runTest(
  deps: ConfigApiDeps,
  section: 'ai' | 'discord' | 'google',
  overrides: ConfigPatch = {},
  sample?: { sender: string; subject: string; body: string },
): Promise<ConfigTestResult> {
  const current = await deps.runtime.get();
  const candidate = applyRuntimeOverrides(current, overrides);

  if (section === 'google') {
    const checks = googleChecks(candidate);
    return {
      ok: candidate.google.configured && candidate.pubsub.configured,
      checks,
      values: {
        publicBaseUrl: candidate.publicBaseUrl,
        redirectUri: candidate.google.redirectUri,
        pushEndpoint: candidate.pubsub.pushEndpoint,
        audience: candidate.pubsub.audience,
        topic: candidate.pubsub.topic,
        serviceAccount: candidate.pubsub.serviceAccount,
      },
    };
  }

  if (section === 'ai') {
    if (!candidate.ai.configured) {
      return { ok: false, error: 'not configured: ai' };
    }
    if (overrides.aiBaseUrl === undefined) {
      try {
        await assertSafeOutboundUrl(candidate.ai.baseUrl!, {
          lookupHost: deps.lookupHost,
          failOnLookupError: true,
        });
      } catch (error) {
        return { ok: false, error: outboundErrorMessage(error) };
      }
    }
    const settings = await readSettings(deps.db);
    const started = Date.now();
    try {
      const decision = await analyzeWithRuntime(
        candidate,
        settings,
        {
          mailbox: 'test@example.com',
          sender: sample?.sender ?? 'Alice <alice@example.com>',
          subject: sample?.subject ?? 'Invoice for last month',
          receivedAt: new Date(),
          body: sample?.body ?? 'Hi, your invoice is attached. Payment is due Friday.',
        },
      );
      return {
        ok: true,
        latencyMs: Date.now() - started,
        decision: {
          notify: decision.notify,
          message: decision.message,
          reason: decision.reason,
        },
      };
    } catch (error) {
      return {
        ok: false,
        error: redactMessage(
          error instanceof Error ? error.message : String(error),
          runtimeSecrets(candidate),
        ),
      };
    }
  }

  if (!candidate.discord.configured) {
    return { ok: false, error: 'not configured: discord' };
  }

  const client = createDiscordClient(staticRuntimeProvider(candidate));
  try {
    const [bot, channel] = await Promise.all([
      client.getBot(),
      client.getChannel(candidate.discord.channelId!),
    ]);
    const messageId = await client.post(
      candidate.discord.channelId!,
      'Gmail → Discord bridge test message. Delivery is configured correctly.',
    );
    return { ok: true, bot, channel, messageId };
  } catch (error) {
    return {
      ok: false,
      error: redactMessage(
        error instanceof Error ? error.message : String(error),
        runtimeSecrets(candidate),
      ),
    };
  }
}

export function createConfigApi(deps: ConfigApiDeps): Router {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      res.json({ config: toConfigView(await deps.runtime.get()) });
    } catch (error) {
      next(error);
    }
  });

  router.put('/', async (req, res, next) => {
    const parsed = configPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request', issues: issues(parsed.error) });
      return;
    }
    try {
      const current = await deps.runtime.get();
      const patch = normalizePatch(parsed.data);
      const problems = await validateAiPatch(current, patch, {
        failOnLookupError: false,
        lookupHost: deps.lookupHost,
      });
      if (problems.length > 0) {
        res.status(400).json({ error: 'invalid_request', issues: problems });
        return;
      }
      res.json(await applyConfigPatch(deps, patch));
    } catch (error) {
      next(error);
    }
  });

  router.post('/test', async (req, res, next) => {
    const parsed = configTestBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'invalid_request', issues: issues(parsed.error) });
      return;
    }
    try {
      const overrides = normalizePatch(parsed.data.overrides ?? {});
      if (parsed.data.section === 'ai') {
        const current = await deps.runtime.get();
        const problems = await validateAiPatch(current, overrides, {
          pathPrefix: 'overrides.',
          failOnLookupError: true,
          lookupHost: deps.lookupHost,
        });
        if (problems.length > 0) {
          res.status(400).json({ error: 'invalid_request', issues: problems });
          return;
        }
      }
      res.json(
        await runTest(
          deps,
          parsed.data.section,
          overrides,
          parsed.data.sample,
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  return router;
}