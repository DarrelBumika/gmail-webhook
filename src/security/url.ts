import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
]);

export async function assertPublicHttpsUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('target URL must be a valid absolute URL');
  }

  if (url.protocol !== 'https:') {
    throw new Error('target URL must use HTTPS');
  }
  if (url.username || url.password) {
    throw new Error('target URL must not contain credentials');
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !hostname ||
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal')
  ) {
    throw new Error('target URL must point to a public host');
  }

  if (isIP(hostname)) {
    if (isBlockedAddress(hostname)) {
      throw new Error('target URL must not resolve to a private address');
    }
    return url;
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error('target URL host could not be resolved');
  }

  if (addresses.length === 0) {
    throw new Error('target URL host could not be resolved');
  }
  if (addresses.some((entry) => isBlockedAddress(entry.address))) {
    throw new Error('target URL must not resolve to a private address');
  }

  return url;
}

export function isBlockedAddress(raw: string): boolean {
  const address = raw.replace(/^\[|\]$/g, '').toLowerCase();
  const version = isIP(address);

  if (version === 4) return isBlockedIpv4(address);
  if (version === 6) return isBlockedIpv6(address);

  // Not an IP literal: reject rather than guessing.
  return true;
}

const BLOCKED_V4: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function isBlockedIpv4(address: string): boolean {
  const value = ipv4ToInt(address);
  return BLOCKED_V4.some(([network, prefix]) => {
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (value & mask) === (ipv4ToInt(network) & mask);
  });
}

function ipv4ToInt(address: string): number {
  return address
    .split('.')
    .map(Number)
    .reduce((acc, part) => ((acc << 8) | part) >>> 0, 0);
}

function isBlockedIpv6(address: string): boolean {
  const bytes = ipv6ToBytes(address);
  if (!bytes) return true;

  // IPv4-mapped and IPv4-compatible forms must be checked as IPv4.
  const firstTwelveZero = bytes.slice(0, 12).every((byte) => byte === 0);
  const mapped = bytes[10] === 0xff && bytes[11] === 0xff;
  if ((mapped || firstTwelveZero) && !isAllZeroOrLoopback(bytes)) {
    return isBlockedIpv4(`${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`);
  }
  if (isAllZeroOrLoopback(bytes)) return true;

  // fc00::/7 unique-local
  if ((bytes[0] & 0xfe) === 0xfc) return true;
  // fe80::/10 link-local
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return true;
  // ff00::/8 multicast
  if (bytes[0] === 0xff) return true;
  // 2001:db8::/32 documentation
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) {
    return true;
  }
  // 2002::/16 6to4
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return true;
  // 64:ff9b::/96 NAT64
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b
  ) {
    return true;
  }
  // 2001::/32 Teredo
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) {
    return true;
  }

  return false;
}

function isAllZeroOrLoopback(bytes: Uint8Array): boolean {
  const allZero = bytes.every((byte) => byte === 0);
  const loopback = bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1;
  return allZero || loopback;
}

function ipv6ToBytes(address: string): Uint8Array | null {
  const halves = address.split('::');
  if (halves.length > 2) return null;

  const parseHalf = (half: string): number[] | null => {
    if (!half) return [];
    const groups: number[] = [];

    for (const group of half.split(':')) {
      if (group.includes('.')) {
        const ipv4 = group.split('.').map(Number);
        if (
          ipv4.length !== 4 ||
          ipv4.some(
            (part) => !Number.isInteger(part) || part < 0 || part > 255,
          )
        ) {
          return null;
        }
        groups.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
        continue;
      }
      if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
      groups.push(Number.parseInt(group, 16));
    }
    return groups;
  };

  const left = parseHalf(halves[0]);
  const right = parseHalf(halves[1] ?? '');
  if (!left || !right) return null;

  let groups: number[];
  if (halves.length === 2) {
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...Array<number>(missing).fill(0), ...right];
  } else {
    if (left.length !== 8) return null;
    groups = left;
  }

  if (groups.length !== 8) return null;
  const bytes = new Uint8Array(16);
  groups.forEach((group, index) => {
    bytes[index * 2] = group >> 8;
    bytes[index * 2 + 1] = group & 0xff;
  });
  return bytes;
}
