import { createHmac, timingSafeEqual } from 'node:crypto';

export interface SignedPayload {
  body: string;
  timestamp: number;
  signature: string;
}

export function signLoopbackPayload(
  secret: string,
  body: string,
  timestamp: number = Math.floor(Date.now() / 1000),
): SignedPayload {
  const signature = `sha256=${createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex')}`;
  return { body, timestamp, signature };
}

export function verifyLoopbackSignature(
  secret: string,
  body: string,
  timestamp: number,
  signature: string,
): boolean {
  const expected = signLoopbackPayload(secret, body, timestamp).signature;
  const provided = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expected);
  return (
    provided.length === expectedBuffer.length &&
    timingSafeEqual(provided, expectedBuffer)
  );
}
