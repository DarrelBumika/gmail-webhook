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

    API_KEY: z.string().min(16),
    TOKEN_ENCRYPTION_KEY: z.string().min(1),
    DEFAULT_OWNER_ID: z.string().min(1).default('default'),

    GOOGLE_CLIENT_ID: z.string().min(1),
    GOOGLE_CLIENT_SECRET: z.string().min(1),
    GOOGLE_REDIRECT_URI: z.string().url(),
    PUBSUB_TOPIC: z
      .string()
      .regex(/^projects\/[^/]+\/topics\/[^/]+$/, 'must be a full Pub/Sub topic name'),
    PUBSUB_VERIFY: booleanString
      .default('true')
      .transform((value) => value === 'true'),
    PUBSUB_AUDIENCE: z.string().url().optional(),
    PUBSUB_SERVICE_ACCOUNT: z.string().email().optional(),

    HERMES_WEBHOOK_URL: z
      .string()
      .url()
      .default('http://127.0.0.1:8644/webhooks/gmail-new-email'),
    HERMES_WEBHOOK_SECRET: z
      .string()
      .min(16)
      .or(z.literal(''))
      .optional()
      .transform((value) => (value === '' ? undefined : value)),
    HERMES_DELIVERY_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),

    PROCESS_ROLE: z.enum(['all', 'api', 'worker']).default('all'),
    SYNC_CONCURRENCY: z.coerce.number().int().positive().default(1),
    DELIVERY_CONCURRENCY: z.coerce.number().int().positive().default(5),

    WATCH_RENEW_CRON: z.string().min(1).default('0 3 * * *'),
    FALLBACK_SYNC_CRON: z.string().min(1).default('*/15 * * * *'),
    DELIVERY_SWEEP_CRON: z.string().min(1).default('*/15 * * * *'),
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV === 'production' && !value.PUBSUB_VERIFY) {
      ctx.addIssue({
        code: 'custom',
        path: ['PUBSUB_VERIFY'],
        message: 'must be true in production',
      });
    }
    try {
      const hermesUrl = new URL(value.HERMES_WEBHOOK_URL);
      const hostname = hermesUrl.hostname.replace(/^\[|\]$/g, '').toLowerCase();
      const loopback = ['127.0.0.1', 'localhost', '::1'].includes(hostname);
      if (hermesUrl.protocol === 'http:' && !loopback) {
        ctx.addIssue({
          code: 'custom',
          path: ['HERMES_WEBHOOK_URL'],
          message: 'must use HTTPS unless it points to loopback',
        });
      }
    } catch {
      ctx.addIssue({
        code: 'custom',
        path: ['HERMES_WEBHOOK_URL'],
        message: 'must be a valid URL',
      });
    }
    if (!value.PUBSUB_VERIFY) return;
    if (!value.PUBSUB_AUDIENCE) {
      ctx.addIssue({
        code: 'custom',
        path: ['PUBSUB_AUDIENCE'],
        message: 'required when PUBSUB_VERIFY=true',
      });
    }
    if (!value.PUBSUB_SERVICE_ACCOUNT) {
      ctx.addIssue({
        code: 'custom',
        path: ['PUBSUB_SERVICE_ACCOUNT'],
        message: 'required when PUBSUB_VERIFY=true',
      });
    }
    if (
      value.NODE_ENV === 'production' &&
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
