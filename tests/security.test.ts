import { describe, expect, it } from 'vitest';
import {
  signHermesPayload,
  verifyHermesSignature,
} from '../src/security/hermesSignature';

describe('Hermes signatures', () => {
  it('produces a verifiable signature over the exact body', () => {
    const body = '{"event":"message.received"}';
    const signed = signHermesPayload('secret', body, 123);
    expect(signed.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(
      verifyHermesSignature('secret', body, 123, signed.signature),
    ).toBe(true);
  });

  it('rejects a tampered body, secret, or timestamp', () => {
    const body = '{"event":"message.received"}';
    const signed = signHermesPayload('secret', body, 123);

    expect(
      verifyHermesSignature('secret', `${body}x`, 123, signed.signature),
    ).toBe(false);
    expect(
      verifyHermesSignature('wrong-secret', body, 123, signed.signature),
    ).toBe(false);
    expect(
      verifyHermesSignature('secret', body, 124, signed.signature),
    ).toBe(false);
  });
});
