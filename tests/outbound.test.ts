import { describe, expect, it, vi } from 'vitest';
import {
  assertSafeOutboundUrl,
  isBlockedHostname,
  isBlockedIp,
  UnsafeOutboundUrlError,
} from '../src/security/outbound';

describe('outbound URL blocklist', () => {
  it('classifies loopback, private, link-local and metadata addresses', () => {
    const blocked = [
      '0.0.0.0',
      '10.1.2.3',
      '100.64.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '192.168.1.10',
      '198.18.0.1',
      '224.0.0.1',
      '255.255.255.255',
      '168.63.129.16',
      '::',
      '::1',
      'fe80::1',
      'fc00::1',
      'fd00:ec2::254',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.1',
    ];
    for (const address of blocked) {
      expect(isBlockedIp(address), address).toBe(true);
    }

    for (const address of [
      '8.8.8.8',
      '93.184.216.34',
      '172.32.0.1',
      '2606:4700:4700::1111',
      '::ffff:8.8.8.8',
    ]) {
      expect(isBlockedIp(address), address).toBe(false);
    }
  });

  it('blocks local and metadata hostnames', () => {
    for (const host of [
      'localhost',
      'api.localhost',
      'metadata.google.internal',
      'metadata.goog',
      'redis',
    ]) {
      expect(isBlockedHostname(host), host).toBe(true);
    }
    expect(isBlockedHostname('api.openai.com')).toBe(false);
  });

  it('rejects private DNS results and unresolvable hosts', async () => {
    await expect(
      assertSafeOutboundUrl('https://provider.example/v1', {
        lookupHost: vi.fn(async () => [
          { address: '93.184.216.34', family: 4 },
          { address: '10.0.0.2', family: 4 },
        ]),
      }),
    ).rejects.toBeInstanceOf(UnsafeOutboundUrlError);

    await expect(
      assertSafeOutboundUrl('https://provider.example.com/v1', {
        lookupHost: vi.fn(async () => {
          throw new Error('ENOTFOUND');
        }),
      }),
    ).rejects.toBeInstanceOf(UnsafeOutboundUrlError);
  });

  it('allows public DNS results and supports fail-open lookup checks', async () => {
    await expect(
      assertSafeOutboundUrl('https://provider.example/v1', {
        lookupHost: vi.fn(async () => [
          { address: '93.184.216.34', family: 4 },
        ]),
      }),
    ).resolves.toBeInstanceOf(URL);

    await expect(
      assertSafeOutboundUrl('https://provider.example/v1', {
        failOnLookupError: false,
        lookupHost: vi.fn(async () => {
          throw new Error('ENOTFOUND');
        }),
      }),
    ).resolves.toBeInstanceOf(URL);
  });
});
