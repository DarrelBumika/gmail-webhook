import { describe, expect, it } from 'vitest';
import {
  TokenCipher,
  deriveStateKey,
  deriveWebhookSecret,
  parseEncryptionKey,
} from '../src/crypto';
import {
  createOAuthState,
  verifyOAuthState,
} from '../src/security/state';

const key = Buffer.alloc(32, 7);

describe('TokenCipher', () => {
  it('round-trips a token', () => {
    const cipher = new TokenCipher(key);
    const encrypted = cipher.encrypt('refresh-token-value');
    expect(encrypted).not.toContain('refresh-token-value');
    expect(cipher.decrypt(encrypted)).toBe('refresh-token-value');
  });

  it('rejects tampered ciphertext', () => {
    const cipher = new TokenCipher(key);
    const encrypted = cipher.encrypt('refresh-token-value');
    const parts = encrypted.split('.');
    parts[3] = Buffer.from('tampered-ciphertext').toString('base64url');
    expect(() => cipher.decrypt(parts.join('.'))).toThrow();
  });

  it('derives stable per-mailbox webhook secrets', () => {
    const a = deriveWebhookSecret(key, 'mailbox-a');
    const b = deriveWebhookSecret(key, 'mailbox-b');
    expect(a).toBe(deriveWebhookSecret(key, 'mailbox-a'));
    expect(a).not.toBe(b);
  });
});

describe('parseEncryptionKey', () => {
  it('accepts hex, base64, and raw 32-byte keys', () => {
    const hex = key.toString('hex');
    expect(parseEncryptionKey(hex)).toEqual(key);
    expect(parseEncryptionKey(key.toString('base64'))).toEqual(key);
    expect(parseEncryptionKey(key.toString('base64url'))).toEqual(key);
    expect(parseEncryptionKey('x'.repeat(32))).toEqual(
      Buffer.from('x'.repeat(32)),
    );
  });

  it('rejects wrong key lengths', () => {
    expect(() => parseEncryptionKey('too-short')).toThrow();
  });
});

describe('OAuth state', () => {
  const stateKey = deriveStateKey(key);

  it('round-trips the owner', () => {
    const state = createOAuthState(stateKey, 'owner-1');
    expect(verifyOAuthState(stateKey, state)).toEqual({ ownerId: 'owner-1' });
  });

  it('rejects a tampered state', () => {
    const state = createOAuthState(stateKey, 'owner-1');
    const tampered = `${state.slice(0, -1)}A`;
    expect(() => verifyOAuthState(stateKey, tampered)).toThrow();
  });

  it('rejects expired state', () => {
    const now = Date.now();
    const state = createOAuthState(stateKey, 'owner-1', now);
    expect(() => verifyOAuthState(stateKey, state, now + 11 * 60 * 1000)).toThrow(
      /expired/,
    );
  });
});
