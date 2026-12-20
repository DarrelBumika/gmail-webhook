import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
} from 'node:crypto';

const VERSION = 'v1';
const IV_BYTES = 12;

function keyIdFor(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 32);
}

export function parseEncryptionKey(raw: string): Buffer {
  const value = raw.trim();
  let key: Buffer | undefined;

  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    key = Buffer.from(value, 'hex');
  } else if (/^[A-Za-z0-9+/_-]{43}=?$/.test(value)) {
    key = Buffer.from(value, 'base64');
  } else if (Buffer.byteLength(value, 'utf8') === 32) {
    key = Buffer.from(value, 'utf8');
  }

  if (!key || key.length !== 32) {
    throw new Error(
      'TOKEN_ENCRYPTION_KEY must be 32 bytes as raw text, 64 hex characters, or base64',
    );
  }
  return key;
}

export class TokenCipher {
  private readonly keyId: string;

  constructor(private readonly key: Buffer) {
    if (key.length !== 32) throw new Error('cipher key must be 32 bytes');
    this.keyId = keyIdFor(key);
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return [
      VERSION,
      this.keyId,
      iv.toString('base64url'),
      tag.toString('base64url'),
      encrypted.toString('base64url'),
    ].join('.');
  }

  decrypt(payload: string): string {
    const parts = payload.split('.');
    if (parts.length === 5) {
      if (parts[0] !== VERSION || !parts[1] || !parts[2] || !parts[3] || !parts[4]) {
        throw new Error('invalid ciphertext format');
      }
      if (parts[1] !== this.keyId) {
        throw new Error('encryption key id mismatch');
      }
      const [, , ivPart, tagPart, dataPart] = parts;
      return this.decryptParts(ivPart, tagPart, dataPart);
    }
    if (parts.length !== 4) throw new Error('invalid ciphertext format');
    const [version, ivPart, tagPart, dataPart] = parts;
    if (version !== VERSION || !ivPart || !tagPart || !dataPart) {
      throw new Error('invalid ciphertext format');
    }
    return this.decryptParts(ivPart, tagPart, dataPart);
  }

  private decryptParts(
    ivPart: string,
    tagPart: string,
    dataPart: string,
  ): string {
    try {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        this.key,
        Buffer.from(ivPart, 'base64url'),
      );
      decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
      return Buffer.concat([
        decipher.update(Buffer.from(dataPart, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
    } catch {
      throw new Error('ciphertext could not be decrypted');
    }
  }
}

export function deriveStateKey(key: Buffer): Buffer {
  return createHmac('sha256', key).update('oauth-state').digest();
}
