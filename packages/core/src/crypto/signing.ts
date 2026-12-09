import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Signed, expiring tokens for links in messages (section M7 step 7): "verify this email channel", "was this
 * alert useful?". The token is `<payload in base64url>.<HMAC-SHA256 of it>`; nothing is stored server-side.
 * The MAC is checked in constant time before the payload is even parsed.
 */
export function signToken(secret: string, payload: Record<string, unknown>, expiresAt: Date): string {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(expiresAt.getTime() / 1000) })).toString(
    'base64url',
  );
  const mac = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${mac}`;
}

/** The payload, or null if the token is malformed, tampered with, signed with another secret or expired. */
export function verifyToken(secret: string, token: string, now = new Date()): Record<string, unknown> | null {
  const [body, mac, extra] = token.split('.');
  if (!body || !mac || extra !== undefined) return null;
  const expected = createHmac('sha256', secret).update(body).digest();
  const given = Buffer.from(mac, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null;
  const exp = (payload as { exp?: unknown }).exp;
  return typeof exp === 'number' && exp * 1000 > now.getTime() ? (payload as Record<string, unknown>) : null;
}

/** What a link token may be used for. A token signed for one purpose is refused for every other. */
export const LINK_PURPOSES = ['feedback', 'verify_channel'] as const;
export type LinkPurpose = (typeof LINK_PURPOSES)[number];

export const LINK_LIFETIME_MS: Record<LinkPurpose, number> = {
  feedback: 30 * 24 * 3600_000,
  verify_channel: 24 * 3600_000,
};

/** A token naming one row (a delivery, a channel) for one purpose. */
export function signLink(secret: string, purpose: LinkPurpose, id: string, now = new Date()): string {
  return signToken(secret, { p: purpose, id }, new Date(now.getTime() + LINK_LIFETIME_MS[purpose]));
}

/** The id a link token names, or null if it isn't valid for this purpose. */
export function verifyLink(secret: string, purpose: LinkPurpose, token: string, now = new Date()): string | null {
  const payload = verifyToken(secret, token, now);
  if (!payload || payload.p !== purpose || typeof payload.id !== 'string') return null;
  return payload.id;
}

/** Placeholder in .env.example so local setup is one `cp`; refused in production. */
export const DEV_ONLY_SIGNING_SECRET = 'dev-only-insecure-signing-secret-not-for-production';
