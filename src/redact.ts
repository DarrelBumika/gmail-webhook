import type { RuntimeConfig } from './runtime-config';

const PLACEHOLDER = '[REDACTED]';

export function redactText(
  input: string,
  secrets: Iterable<string>,
): string {
  let value = input;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      value = value.split(secret).join(PLACEHOLDER);
    }
  }
  return value;
}

export function runtimeSecrets(runtime: RuntimeConfig): string[] {
  return [runtime.ai.apiKey, runtime.discord.botToken, runtime.google.clientSecret]
    .filter((value): value is string => Boolean(value));
}

export function redactError(
  error: unknown,
  secrets: Iterable<string>,
): Error {
  const values = [...secrets];
  if (!(error instanceof Error)) {
    return new Error(redactText(String(error), values));
  }
  const redacted = new Error(redactText(error.message, values));
  redacted.name = error.name;
  redacted.stack = error.stack ? redactText(error.stack, values) : undefined;
  return redacted;
}

export function redactMessage(
  message: string,
  secrets: Iterable<string>,
): string {
  return redactText(message, secrets);
}