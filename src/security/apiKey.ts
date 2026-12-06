import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';

export function requireApiKey(apiKey: string): RequestHandler {
  const expected = createHash('sha256').update(apiKey).digest();

  return (req, res, next) => {
    const headerKey = req.header('x-api-key');
    const auth = req.header('authorization');
    const bearer =
      auth?.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : undefined;
    const providedKey = headerKey ?? bearer;

    if (!providedKey) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }

    const provided = createHash('sha256').update(providedKey).digest();
    if (!timingSafeEqual(provided, expected)) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }

    next();
  };
}
