import { z } from 'zod';

const booleanString = z.enum(['true', 'false']);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

    API_KEY: z.string().min(32),
    TOKEN_ENCRYPTION_KEY: z.string().min(1),
    DEFAULT_OWNER_ID: z.string().min(1).default('default'),

    GOOGLE_CLIENT_ID: z.string().min(1).optional(),
    GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
    GOOGLE_REDIRECT_URI: z.string().url().optional(),
    PUBSUB_TOPIC: z
      .string()
      .regex(/^projects\/[^/]+\/topics\/[^/]+$/, 'must be a full Pub/Sub topic name')
      .optional(),
    PUBSUB_VERIFY: booleanString
      .default('true')
      .transform((value) => value === 'true'),
    PUBSUB_AUDIENCE: z.string().url().optional(),
    PUBSUB_SERVICE_ACCOUNT: z.string().email().optional(),

    AI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
    AI_API_KEY: z.string().min(1).optional(),
    AI_MODEL: z.string().min(1).optional(),
    AI_TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
    AI_DAILY_CAP: z.coerce.number().int().min(0).max(100_000).default(200),

    DISCORD_BOT_TOKEN: z.string().min(1).optional(),
    DISCORD_CHANNEL_ID: z
      .string()
      .regex(/^\d{5,32}$/, 'must be a Discord channel id')
      .optional(),
    DISCORD_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
    DISCORD_MAX_CHUNKS: z.coerce.number().int().min(1).max(10).default(3),

    DASHBOARD_URL: z.preprocess(
      (value) => (value === '' || value === undefined ? undefined : value),
      z.string().url().optional(),
    ),
    PUBLIC_BASE_URL: z.preprocess(
      (value) => (value === '' || value === undefined ? undefined : value),
      z.string().url().optional(),
    ),
    DASHBOARD_PASSWORD: z.preprocess(
      (value) => (value === '' || value === undefined ? undefined : value),
      z.string().min(16).optional(),
    ),
    DASHBOARD_SESSION_SECRET: z.preprocess(
      (value) => (value === '' || value === undefined ? undefined : value),
      z.string().min(32).optional(),
    ),
    DASHBOARD_DIST: z.preprocess(
      (value) => (value === '' || value === undefined ? undefined : value),
      z.string().optional(),
    ),

    PROCESS_ROLE: z.enum(['all', 'api', 'worker']).default('all'),
    SYNC_CONCURRENCY: z.coerce.number().int().positive().default(1),
    DELIVERY_CONCURRENCY: z.coerce.number().int().positive().default(5),
    MESSAGE_BODY_MAX_CHARS: z.coerce.number().int().positive().default(20_000),
    MESSAGE_RETENTION_DAYS: z.coerce.number().int().min(0).max(3650).default(30),

    WATCH_RENEW_CRON: z.string().min(1).default('0 3 * * *'),
    FALLBACK_SYNC_CRON: z.string().min(1).default('*/15 * * * *'),
    DELIVERY_SWEEP_CRON: z.string().min(1).default('*/15 * * * *'),
    RETENTION_PURGE_CRON: z.string().min(1).default('30 3 * * *'),
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV === 'production' && !value.PUBSUB_VERIFY) {
      ctx.addIssue({
        code: 'custom',
        path: ['PUBSUB_VERIFY'],
        message: 'must be true in production',
      });
    }
    if (value.DASHBOARD_PASSWORD && !value.DASHBOARD_SESSION_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['DASHBOARD_SESSION_SECRET'],
        message: 'required when DASHBOARD_PASSWORD is set',
      });
    }
    if (!value.PUBSUB_VERIFY) return;

    if (
      value.NODE_ENV === 'production' &&
      value.GOOGLE_REDIRECT_URI &&
      !value.GOOGLE_REDIRECT_URI.startsWith('https://')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['GOOGLE_REDIRECT_URI'],
        message: 'must use HTTPS in production',
      });
    }
  });

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  return parsed.data;
}
