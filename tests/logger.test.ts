import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger, REDACT_PATHS } from '../src/logger';

function captureLogs() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk));
      callback();
    },
  });
  return {
    logger: createLogger('info', 'test', destination),
    output: () => lines.join(''),
  };
}

describe('logger redaction', () => {
  it('configures redaction paths for session cookies and credentials', () => {
    expect(REDACT_PATHS).toEqual(
      expect.arrayContaining([
        'req.headers.authorization',
        'req.headers["x-api-key"]',
        'req.headers.cookie',
        'req.headers["set-cookie"]',
        'res.headers["set-cookie"]',
        'res.headers.cookie',
        'headers.authorization',
        'headers["x-api-key"]',
        'headers.cookie',
        'headers["set-cookie"]',
      ]),
    );
  });

  it('censors cookies and set-cookie headers in emitted logs', () => {
    const { logger, output } = captureLogs();
    logger.info(
      {
        req: {
          headers: {
            cookie: 'session=request-secret',
            authorization: 'Bearer request-token',
            'x-api-key': 'request-key',
          },
        },
        res: {
          headers: {
            'set-cookie': 'session=response-secret; Path=/; HttpOnly',
          },
        },
        headers: {
          cookie: 'session=generic-secret',
          'set-cookie': 'session=generic-set-secret',
        },
      },
      'request completed',
    );

    const line = output();
    expect(line).toContain('[REDACTED]');
    for (const secret of [
      'request-secret',
      'request-token',
      'request-key',
      'response-secret',
      'generic-secret',
      'generic-set-secret',
    ]) {
      expect(line).not.toContain(secret);
    }
  });
});
