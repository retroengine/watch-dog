const MASK = '••••';

/**
 * The forms a secret can take when a server echoes it back: as sent, URL-encoded, base64, and the token
 * part of an "<scheme> <token>" value such as "Bearer abc". Values under 4 characters are skipped, since
 * masking them would garble ordinary text.
 */
function forms(secret: string): string[] {
  const out = new Set<string>();
  const add = (v: string) => {
    if (v.length >= 4) out.add(v);
  };
  const variants = (v: string) => {
    add(v);
    add(encodeURIComponent(v));
    add(Buffer.from(v, 'utf8').toString('base64'));
    add(Buffer.from(v, 'utf8').toString('base64url'));
    // As it appears inside a JSON string, including PHP's escaped slashes.
    const json = JSON.stringify(v).slice(1, -1);
    add(json);
    add(json.replaceAll('/', '\\/'));
  };
  variants(secret);
  const token = secret.split(' ').at(-1);
  if (token && token !== secret && token.length >= 8) variants(token);
  // Longest first, so "Bearer abc…" is masked whole before its token part is looked for.
  return [...out].sort((a, b) => b.length - a.length);
}

/** Replaces every occurrence of the given secret values (in their common forms) with ••••. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) for (const f of forms(secret)) result = result.split(f).join(MASK);
  return result;
}
