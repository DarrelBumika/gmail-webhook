import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import type { Config } from '../config';
import { readCookie, SESSION_COOKIE_NAME, verifySessionToken } from './session';
import type { ThrottleStore } from './throttle';

function hash(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function apiKeyMatches(expected: string, provided: string): boolean {
  return timingSafeEqual(hash(expected), hash(provided));
}

function providedApiKey(authorization: string | undefined, headerKey: string | undefined): string | undefined {
  const bearer =
    authorization?.toLowerCase().startsWith('bearer ')
      ? authorization.slice(7).trim()
      : undefined;
  return headerKey ?? bearer;
}

export function isAuthenticated(
  config: Config,
  authorization: string | undefined,
  headerKey: string | undefined,
  cookieHeader: string | undefined,
): boolean {
  const key = providedApiKey(authorization, headerKey);
  if (key && apiKeyMatches(config.API_KEY, key)) return true;

  const secret = config.DASHBOARD_SESSION_SECRET;
  if (!secret) return false;

  return verifySessionToken(
    secret,
    readCookie(cookieHeader, SESSION_COOKIE_NAME),
  );
}

export function requireAuth(
  config: Config,
  throttle: ThrottleStore,
): RequestHandler {
  return async (req, res, next) => {
    const authorization = req.header('authorization');
    const headerKey = req.header('x-api-key');
    const key = providedApiKey(authorization, headerKey);
    const throttleKey = `api-key:${req.ip ?? 'unknown'}`;

    try {
      if (key && (await throttle.isThrottled(throttleKey))) {
        res.status(429).json({ error: 'throttled' });
        return;
      }

      const ok = isAuthenticated(config, authorization, headerKey, req.header('cookie'));
      if (!ok) {
        if (key) await throttle.recordFailure(throttleKey);
        res.status(401).json({ error: 'unauthorized' });
        return;
      }

      if (key) await throttle.clearFailures(throttleKey);
      next();
    } catch (error) {
      next(error);
    }
  };
}
