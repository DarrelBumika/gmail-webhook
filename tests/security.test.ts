import { describe, expect, it } from 'vitest';
import {
  assertPublicHttpsUrl,
  isBlockedAddress,
} from '../src/security/url';
import {
  signLoopbackPayload,
  verifyLoopbackSignature,
} from '../src/security/webhookSignature';

describe('assertPublicHttpsUrl', () => {
  it('accepts a public HTTPS IP', async () => {
    await expect(assertPublicHttpsUrl('https://8.8.8.8/hook')).resolves.toBeInstanceOf(
      URL,
    );
  });

  it.each([
    'http://8.8.8.8/hook',
    'https://localhost/hook',
    'https://127.0.0.1/hook',
    'https://10.0.0.1/hook',
    'https://192.168.1.10/hook',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/hook',
    'https://user:pass@8.8.8.8/hook',
    'https://metadata.google.internal/hook',
  ])('rejects %s', async (url) => {
    await expect(assertPublicHttpsUrl(url)).rejects.toThrow();
  });
});

describe('isBlockedAddress', () => {
  it.each([
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '127.0.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '192.168.0.1',
    '::1',
    'fc00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '0:0:0:0:0:ffff:127.0.0.1',
    '::127.0.0.1',
    '2002:0a00:0001::1',
  ])('blocks %s', (address) => {
    expect(isBlockedAddress(address)).toBe(true);
  });

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '2606:4700:4700::1111',
    '::ffff:808:808',
  ])('allows %s', (address) => {
    expect(isBlockedAddress(address)).toBe(false);
  });
});

describe('webhook signatures', () => {
  it('signs and verifies the timestamped body', () => {
    const signed = signLoopbackPayload('secret', '{"ok":true}', 123);
    expect(signed.signature).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(
      verifyLoopbackSignature('secret', signed.body, 123, signed.signature),
    ).toBe(true);
    expect(
      verifyLoopbackSignature('secret', signed.body, 124, signed.signature),
    ).toBe(false);
  });
});
