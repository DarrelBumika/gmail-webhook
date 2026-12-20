import { z } from 'zod';
import type {
  RuntimeConfig,
  RuntimeConfigProvider,
} from '../runtime-config';
import { PermanentError, NotConfiguredError, RetryableError } from '../errors';
import { redactText, runtimeSecrets } from '../redact';
import { renderUserPrompt, type Settings } from './settings';

export interface EmailAnalysisInput {
  mailbox: string;
  sender: string;
  subject: string;
  receivedAt: Date;
  body: string;
}

export interface AiDecision {
  notify: boolean;
  message: string;
  reason: string;
  raw: unknown;
}

export interface AiClient {
  analyze(input: EmailAnalysisInput, settings: Settings): Promise<AiDecision>;
}

const PERMANENT_STATUS = new Set([400, 401, 403, 404, 413, 422]);

export const MAX_RESPONSE_TOKENS = 512;

export interface AiRequestFeatures {
  temperature: boolean;
  responseFormat: boolean;
}

export interface AiCapabilityState {
  key: string | null;
  features: AiRequestFeatures;
}

const FULL_FEATURES: AiRequestFeatures = {
  temperature: true,
  responseFormat: true,
};

// Some OpenAI-compatible providers reject temperature or response_format with
// a 400. Drop the optional fields progressively and remember what worked.
const FEATURE_ATTEMPTS: AiRequestFeatures[] = [
  FULL_FEATURES,
  { temperature: false, responseFormat: true },
  { temperature: false, responseFormat: false },
];

const decisionSchema = z.object({
  notify: z.boolean(),
  message: z.string().default(''),
  reason: z.string().default(''),
});

interface ChatResponse {
  choices?: Array<{ message?: { content?: string | null } }>;
}

export function extractJsonObject(content: string): unknown {
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new RetryableError('AI response did not contain a JSON object');
  }
  try {
    return JSON.parse(content.slice(start, end + 1));
  } catch {
    throw new RetryableError('AI response was not valid JSON');
  }
}

export async function analyzeWithRuntime(
  runtime: RuntimeConfig,
  settings: Settings,
  input: EmailAnalysisInput,
  capabilityState?: AiCapabilityState,
): Promise<AiDecision> {
  if (!runtime.ai.configured) throw new NotConfiguredError('ai');

  const secrets = runtimeSecrets(runtime);
  const baseUrl = runtime.ai.baseUrl!.replace(/\/+$/, '');
  const capabilityKey = `${baseUrl}\0${runtime.ai.model}`;
  const cachedFeatures =
    capabilityState?.key === capabilityKey
      ? capabilityState.features
      : FULL_FEATURES;
  const startIndex = Math.max(
    0,
    FEATURE_ATTEMPTS.findIndex(
      (entry) =>
        entry.temperature === cachedFeatures.temperature &&
        entry.responseFormat === cachedFeatures.responseFormat,
    ),
  );
  const messages = [
    { role: 'system', content: settings.systemPrompt },
    {
      role: 'user',
      content: renderUserPrompt(settings.userPromptTemplate, input),
    },
  ];

  let response: Response | null = null;
  for (let index = startIndex; index < FEATURE_ATTEMPTS.length; index += 1) {
    const features = FEATURE_ATTEMPTS[index]!;
    const request: Record<string, unknown> = {
      model: runtime.ai.model,
      max_tokens: MAX_RESPONSE_TOKENS,
      messages,
    };
    if (features.temperature) request.temperature = settings.temperature;
    if (features.responseFormat) {
      request.response_format = { type: 'json_object' };
    }

    try {
      response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        redirect: 'manual',
        signal: AbortSignal.timeout(runtime.ai.timeoutMs),
        headers: {
          authorization: `Bearer ${runtime.ai.apiKey}`,
          'content-type': 'application/json',
          'user-agent': 'gmail-ai-discord/2.0',
        },
        body: JSON.stringify(request),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new RetryableError(
        `AI request failed: ${redactText(message, secrets)}`,
      );
    }

    if (response.status >= 300 && response.status < 400) {
      throw new PermanentError(
        'AI provider redirected with 3xx; redirects are not followed',
      );
    }

    if (response.status === 400 && index + 1 < FEATURE_ATTEMPTS.length) {
      await response.body?.cancel().catch(() => undefined);
      continue;
    }

    if (response.ok && capabilityState) {
      capabilityState.key = capabilityKey;
      capabilityState.features = features;
    }
    break;
  }

  if (!response) {
    throw new PermanentError('AI provider responded with 400');
  }

  if (!response.ok) {
    const message = `AI provider responded with ${response.status}`;
    if (PERMANENT_STATUS.has(response.status)) {
      throw new PermanentError(message);
    }
    const retryAfter = Number(response.headers.get('retry-after'));
    throw new RetryableError(
      message,
      Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : undefined,
    );
  }

  let payload: ChatResponse;
  try {
    payload = (await response.json()) as ChatResponse;
  } catch {
    throw new RetryableError('AI provider returned malformed JSON');
  }

  const content = payload.choices?.[0]?.message?.content;
  if (!content || !content.trim()) {
    throw new RetryableError('AI response had no content');
  }

  const parsed = decisionSchema.safeParse(extractJsonObject(content));
  if (!parsed.success) {
    throw new RetryableError('AI response did not match the expected JSON shape');
  }
  if (parsed.data.notify && !parsed.data.message.trim()) {
    throw new RetryableError('AI requested a notification without a message');
  }

  return {
    notify: parsed.data.notify,
    message: parsed.data.message.trim(),
    reason: parsed.data.reason.trim(),
    raw: parsed.data,
  };
}

export function createAiClient(
  runtime: RuntimeConfigProvider,
): AiClient {
  const capabilityState: AiCapabilityState = {
    key: null,
    features: FULL_FEATURES,
  };
  return {
    async analyze(input, settings) {
      const current = await runtime.get();
      return analyzeWithRuntime(current, settings, input, capabilityState);
    },
  };
}