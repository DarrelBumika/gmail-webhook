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

function errorDetail(text: string, secrets: string[]): string {
  return redactText(text.replace(/\s+/g, ' ').trim().slice(0, 300), secrets);
}

export async function analyzeWithRuntime(
  runtime: RuntimeConfig,
  settings: Settings,
  input: EmailAnalysisInput,
): Promise<AiDecision> {
  if (!runtime.ai.configured) throw new NotConfiguredError('ai');

  const secrets = runtimeSecrets(runtime);
  const baseUrl = runtime.ai.baseUrl!.replace(/\/+$/, '');
  const request = {
    model: runtime.ai.model,
    temperature: settings.temperature,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: settings.systemPrompt },
      {
        role: 'user',
        content: renderUserPrompt(settings.userPromptTemplate, input),
      },
    ],
  };

  let response: Response;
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
    throw new RetryableError(`AI request failed: ${redactText(message, secrets)}`);
  }

  if (response.status >= 300 && response.status < 400) {
    throw new PermanentError(
      'AI provider redirected with 3xx; redirects are not followed',
    );
  }

  if (!response.ok) {
    const detail = errorDetail(await response.text().catch(() => ''), secrets);
    const message = `AI provider responded with ${response.status}${
      detail ? `: ${detail}` : ''
    }`;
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
  return {
    async analyze(input, settings) {
      const current = await runtime.get();
      return analyzeWithRuntime(current, settings, input);
    },
  };
}