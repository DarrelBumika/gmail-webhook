import { createHmac, timingSafeEqual } from 'node:crypto';

export interface HermesSignature {
  timestamp: number;
  signature: string;
}

/**
 * Hermes generic webhook V2: hex HMAC-SHA256 over `${timestamp}.${rawBody}`,
 * sent as `X-Webhook-Signature-V2` with a matching `X-Webhook-Timestamp`.
 */
export function signHermesPayload(
  secret: string,
  body: string,
  timestamp: number = Math.floor(Date.now() / 1000),
): HermesSignature {
  return {
    timestamp,
    signature: createHmac('sha256', secret)
      .update(`${timestamp}.${body}`)
      .digest('hex'),
  };
}

export function verifyHermesSignature(
  secret: string,
  body: string,
  timestamp: number,
  signature: string,
): boolean {
  if (!Number.isFinite(timestamp)) return false;
  const expected = signHermesPayload(
    secret,
    body,
    Math.floor(timestamp),
  ).signature;
  const provided = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  return (
    provided.length === expectedBuffer.length &&
    timingSafeEqual(provided, expectedBuffer)
  );
}