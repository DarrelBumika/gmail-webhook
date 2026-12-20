import { createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE_NAME = 'gmail_dashboard_session';
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

function sign(secret: string, expiresAt: number): string {
  return createHmac('sha256', secret)
    .update(String(expiresAt))
    .digest('base64url');
}

export function createSessionToken(secret: string, ttlSeconds: number): string {
  const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
  return `${expiresAt}.${sign(secret, expiresAt)}`;
}

const revokedSessionTokens = new Set<string>();

export function revokeSessionToken(token: string | undefined): void {
  if (token) revokedSessionTokens.add(token);
}

export function verifySessionToken(
  secret: string,
  token: string | undefined,
): boolean {
  if (!token) return false;

  const [expiresRaw, signature] = token.split('.');
  if (!expiresRaw || !signature) return false;

  const expiresAt = Number(expiresRaw);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() / 1000) {
    return false;
  }

  const expected = Buffer.from(sign(secret, expiresAt));
  const received = Buffer.from(signature);
  if (
    expected.length !== received.length ||
    !timingSafeEqual(expected, received)
  ) {
    return false;
  }
  if (revokedSessionTokens.has(token)) return false;
  return true;
}

function decodeCookieValue(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

export function readCookie(
  header: string | undefined,
  name: string,
): string | undefined {
  if (!header) return undefined;

  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    return decodeCookieValue(part.slice(index + 1).trim());
  }
  return undefined;
}
