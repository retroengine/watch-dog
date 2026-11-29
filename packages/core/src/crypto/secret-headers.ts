import { open, seal, type KeyRing } from './secrets';

/**
 * Secret header values, stored per header (not as one blob) so updating one never decrypts the others:
 * the API only seals, and only the worker opens. `hint` is the last four characters for display, kept
 * only for values of 12+ characters so short secrets reveal nothing.
 */
export type StoredSecretHeader = { sealed: string; hint: string | null };
export type StoredSecretHeaders = Record<string, StoredSecretHeader>;

const MASK = '••••';

export function secretContext(owner: string, headerName: string): string {
  return `${owner}:secret:${headerName.toLowerCase()}`;
}

export function sealHeader(ring: KeyRing, owner: string, name: string, value: string): StoredSecretHeader {
  return { sealed: seal(ring, value, secretContext(owner, name)), hint: value.length >= 12 ? value.slice(-4) : null };
}

export function openHeaders(ring: KeyRing, owner: string, stored: StoredSecretHeaders): Record<string, string> {
  return Object.fromEntries(
    Object.entries(stored).map(([name, s]) => [name, open(ring, s.sealed, secretContext(owner, name))]),
  );
}

export function maskHeaders(stored: StoredSecretHeaders): { name: string; value: string }[] {
  return Object.entries(stored).map(([name, s]) => ({ name, value: s.hint ? `${MASK}${s.hint}` : MASK }));
}

export function parseStoredSecrets(text: string | null): StoredSecretHeaders {
  if (!text) return {};
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null) return {};
  const out: StoredSecretHeaders = {};
  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value === 'object' && value !== null && 'sealed' in value && typeof value.sealed === 'string') {
      const hint = 'hint' in value && typeof value.hint === 'string' ? value.hint : null;
      out[name] = { sealed: value.sealed, hint };
    }
  }
  return out;
}
