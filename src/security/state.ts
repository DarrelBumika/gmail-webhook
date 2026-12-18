import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const MAX_AGE_MS = 10 * 60 * 1000;

const usedStates = new Set<string>();

interface OAuthStatePayload {
  ownerId: string;
  issuedAt: number;
  nonce: string;
}

export function createOAuthState(
  key: Buffer,
  ownerId: string,
  now: number = Date.now(),
): string {
  const payload: OAuthStatePayload = {
    ownerId,
    issuedAt: now,
    nonce: randomBytes(16).toString('base64url'),
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = sign(key, body);
  return `${body}.${signature}`;
}

export function verifyOAuthState(
  key: Buffer,
  state: string,
  now: number = Date.now(),
): { ownerId: string } {
  const [body, signature] = state.split('.');
  if (!body || !signature) throw new Error('invalid OAuth state');

  const expected = sign(key, body);
  const providedBuffer = Buffer.from(signature, 'base64url');
  const expectedBuffer = Buffer.from(expected, 'base64url');
  if (
    providedBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(providedBuffer, expectedBuffer)
  ) {
    throw new Error('invalid OAuth state signature');
  }

  let payload: OAuthStatePayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw new Error('invalid OAuth state payload');
  }

  if (
    typeof payload.ownerId !== 'string' ||
    typeof payload.issuedAt !== 'number' ||
    now - payload.issuedAt > MAX_AGE_MS
  ) {
    throw new Error('expired OAuth state');
  }
  if (usedStates.has(state)) throw new Error('OAuth state replay');
  usedStates.add(state);
  return { ownerId: payload.ownerId };
}

function sign(key: Buffer, body: string): string {
  return createHmac('sha256', key).update(body).digest('base64url');
}
