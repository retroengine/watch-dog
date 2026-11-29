import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** Keys by id; new data uses `currentId`, older ids stay readable so keys can be rotated (section M4 step 2). */
export type KeyRing = { currentId: string; keys: ReadonlyMap<string, Buffer> };

export class SecretError extends Error {
  override name = 'SecretError';
}

/** Parses "v1:<base64>,v2:<base64>". Every key must be exactly 32 bytes (AES-256). */
export function parseKeyRing(spec: string, currentId: string): KeyRing {
  const keys = new Map<string, Buffer>();
  const entries = spec
    .split(',')
    .map((e) => e.trim())
    .filter(Boolean);
  for (const [index, entry] of entries.entries()) {
    const colon = entry.indexOf(':');
    const id = colon > 0 ? entry.slice(0, colon) : '';
    const key = Buffer.from(colon > 0 ? entry.slice(colon + 1) : '', 'base64');
    if (!/^[A-Za-z0-9_-]{1,16}$/.test(id) || key.length !== 32) {
      // Never echo any part of the entry: without an id, its start would be key material.
      throw new SecretError(`Encryption key number ${index + 1} must be "<id>:<32 bytes in base64>"`);
    }
    if (keys.has(id)) throw new SecretError(`Encryption key "${id}" appears twice`);
    keys.set(id, key);
  }
  if (!keys.has(currentId)) throw new SecretError(`Current key "${currentId}" is not in the ring`);
  return { currentId, keys };
}

/**
 * AES-256-GCM with a fresh random 12-byte IV every time (reusing an IV with the same key breaks GCM).
 * `context` is authenticated but not stored: it binds the ciphertext to one row and field, e.g.
 * "monitor:<id>:secret:Authorization", so it can't be moved elsewhere. Output: keyId.iv.tag.data.
 */
export function seal(ring: KeyRing, plaintext: string, context: string): string {
  const key = ring.keys.get(ring.currentId);
  if (!key) throw new SecretError('Current key missing');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context, 'utf8'));
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [
    ring.currentId,
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    data.toString('base64url'),
  ].join('.');
}

/** Decrypts and authenticates. Throws SecretError if the key, context or any byte is wrong. */
export function open(ring: KeyRing, sealed: string, context: string): string {
  const [keyId, iv, tag, data, extra] = sealed.split('.');
  const key = keyId ? ring.keys.get(keyId) : undefined;
  if (!key || !iv || !tag || data === undefined || extra !== undefined) throw new SecretError('Unreadable secret');
  try {
    const ivBytes = Buffer.from(iv, 'base64url');
    if (ivBytes.length !== 12) throw new SecretError('Unreadable secret');
    const decipher = createDecipheriv('aes-256-gcm', key, ivBytes, { authTagLength: 16 });
    decipher.setAAD(Buffer.from(context, 'utf8'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    throw new SecretError('Unreadable secret');
  }
}

/** The id of the key a sealed value used, for re-encrypting after rotation. */
export function keyIdOf(sealed: string): string | undefined {
  return sealed.split('.', 1)[0];
}

/** The key shipped in .env.example so local setup is one `cp`. Refused outside development and test. */
export const DEV_ONLY_ENCRYPTION_KEY = Buffer.from('dev-only-insecure-key-32-bytes!!', 'utf8');

export function assertKeyRingAllowedIn(nodeEnv: string | undefined, ring: KeyRing): void {
  if (nodeEnv === 'development' || nodeEnv === 'test') return;
  for (const [id, key] of ring.keys) {
    if (key.equals(DEV_ONLY_ENCRYPTION_KEY)) {
      throw new SecretError(
        `Encryption key "${id}" is the development key; generate one with: openssl rand -base64 32`,
      );
    }
  }
}
