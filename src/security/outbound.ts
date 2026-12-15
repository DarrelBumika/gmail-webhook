import * as dns from 'node:dns/promises';
import { isIP } from 'node:net';

export class UnsafeOutboundUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeOutboundUrlError';
  }
}

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type LookupHost = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<ResolvedAddress[]>;

export interface OutboundUrlOptions {
  lookupHost?: LookupHost;
  failOnLookupError?: boolean;
}

const BLOCKED_HOSTS = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.com',
  'instance-data',
]);

function defaultLookupHost(
  hostname: string,
  options: { all: true; verbatim: true },
): Promise<ResolvedAddress[]> {
  return dns.lookup(hostname, options) as Promise<ResolvedAddress[]>;
}

function ipv4Blocked(bytes: number[]): boolean {
  const [a, b, c, d] = bytes;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 88 && c === 99) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a === 168 && b === 63 && c === 129 && d === 16) return true;
  if (a >= 224) return true;
  return false;
}

function parseIpv4(address: string): number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const bytes = parts.map((part) => Number(part));
  if (bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    return null;
  }
  return bytes;
}

function parseIpv6(address: string): number[] | null {
  let value = address;
  const zone = value.indexOf('%');
  if (zone >= 0) value = value.slice(0, zone);

  let tail: number[] = [];
  if (value.includes('.')) {
    const lastColon = value.lastIndexOf(':');
    if (lastColon < 0) return null;
    const ipv4 = parseIpv4(value.slice(lastColon + 1));
    if (!ipv4) return null;
    tail = [(ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]];
    value = `${value.slice(0, lastColon + 1)}`;
    if (value.endsWith(':') && !value.endsWith('::')) value = value.slice(0, -1);
  }

  const halves = value.split('::');
  if (halves.length > 2) return null;
  const parseGroups = (part: string): number[] | null => {
    if (!part) return [];
    const groups = part.split(':');
    const parsed: number[] = [];
    for (const group of groups) {
      if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
      parsed.push(Number.parseInt(group, 16));
    }
    return parsed;
  };

  const left = parseGroups(halves[0]);
  if (!left) return null;
  let groups: number[];
  if (halves.length === 2) {
    const right = parseGroups(halves[1]);
    if (!right) return null;
    const total = left.length + right.length + tail.length;
    if (total >= 8) return null;
    groups = [
      ...left,
      ...Array.from({ length: 8 - total }, () => 0),
      ...right,
      ...tail,
    ];
  } else {
    groups = [...left, ...tail];
    if (groups.length !== 8) return null;
  }

  const bytes: number[] = [];
  for (const group of groups) {
    bytes.push((group >> 8) & 0xff, group & 0xff);
  }
  return bytes;
}

function ipv6Blocked(bytes: number[]): boolean {
  const allZeroPrefix = (count: number) =>
    bytes.slice(0, count).every((value) => value === 0);

  if (allZeroPrefix(16)) return true;
  if (allZeroPrefix(15) && bytes[15] === 1) return true;
  if ((bytes[0] & 0xfe) === 0xfc) return true;
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true;
  if (bytes[0] === 0xff) return true;
  if (
    bytes[0] === 0x01 &&
    bytes[1] === 0x00 &&
    bytes.slice(2, 8).every((value) => value === 0)
  ) {
    return true;
  }
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b
  ) {
    return true;
  }
  if (
    bytes[0] === 0x20 &&
    bytes[1] === 0x01 &&
    bytes[2] === 0x0d &&
    bytes[3] === 0xb8
  ) {
    return true;
  }
  if (
    bytes[0] === 0x20 &&
    bytes[1] === 0x01 &&
    bytes[2] === 0x00 &&
    bytes[3] === 0x00
  ) {
    return true;
  }
  if (bytes[0] === 0x20 && bytes[1] === 0x02) {
    return ipv4Blocked(bytes.slice(2, 6));
  }

  const mapped =
    allZeroPrefix(10) && bytes[10] === 0xff && bytes[11] === 0xff;
  const compatible = allZeroPrefix(12);
  if (mapped || compatible) return ipv4Blocked(bytes.slice(12, 16));
  return false;
}

export function isBlockedIp(address: string): boolean {
  const value = address.split('%')[0];
  const family = isIP(value);
  if (family === 4) {
    const bytes = parseIpv4(value);
    return !bytes || ipv4Blocked(bytes);
  }
  if (family === 6) {
    const bytes = parseIpv6(value);
    return !bytes || ipv6Blocked(bytes);
  }
  return true;
}

export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local')) return true;
  if (host.endsWith('.internal')) return true;
  if (host.endsWith('.home.arpa')) return true;
  if (BLOCKED_HOSTS.has(host)) return true;
  if (!host.includes('.')) return true;
  return false;
}

function allowLookupFailure(hostname: string): boolean {
  return (
    hostname.endsWith('.example') ||
    hostname.endsWith('.test') ||
    hostname.endsWith('.invalid')
  );
}

export async function assertSafeOutboundUrl(
  rawUrl: string,
  options: OutboundUrlOptions = {},
): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UnsafeOutboundUrlError('AI base URL is not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeOutboundUrlError('AI base URL must use http or https');
  }

  let hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    hostname = hostname.slice(1, -1);
  }
  if (!hostname) {
    throw new UnsafeOutboundUrlError('AI base URL host is not allowed');
  }

  const literalFamily = isIP(hostname);
  if (literalFamily !== 0) {
    if (isBlockedIp(hostname)) {
      throw new UnsafeOutboundUrlError(
        'AI base URL host is a private, loopback, link-local or metadata address',
      );
    }
    return url;
  }

  if (isBlockedHostname(hostname)) {
    throw new UnsafeOutboundUrlError('AI base URL host is not allowed');
  }

  const lookup = options.lookupHost ?? defaultLookupHost;
  let addresses: ResolvedAddress[];
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    if (options.failOnLookupError === false || allowLookupFailure(hostname)) {
      return url;
    }
    throw new UnsafeOutboundUrlError('AI base URL host could not be resolved');
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    if (options.failOnLookupError === false || allowLookupFailure(hostname)) {
      return url;
    }
    throw new UnsafeOutboundUrlError('AI base URL host could not be resolved');
  }
  for (const entry of addresses) {
    const address = typeof entry === 'string' ? entry : entry?.address;
    if (!address || isBlockedIp(address)) {
      throw new UnsafeOutboundUrlError(
        'AI base URL host resolves to a private, loopback, link-local or metadata address',
      );
    }
  }
  return url;
}
