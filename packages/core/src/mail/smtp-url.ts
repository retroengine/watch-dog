/**
 * Why an SMTP_URL is unsafe in production, or null if it's fine (section M12, from the M3 security review).
 * Plain `smtp://` upgrades to TLS only if the server offers STARTTLS, so anyone on the path can strip the
 * offer and read password-reset links. Production needs `smtps://` (TLS from the first byte) or
 * `smtp://…?requireTLS=true` (fail instead of sending in the clear), with certificate checks left on.
 * The query flags are the ones nodemailer reads from the URL. Never throws: a TypeError from `new URL`
 * carries the whole input, password included, and startup would print it.
 */
export function smtpUrlProblem(smtpUrl: string): string | null {
  const url = URL.parse(smtpUrl);
  if (!url) return 'Must be a valid URL';
  const flag = (name: string) => url.searchParams.get(name);
  if (flag('tls.rejectUnauthorized') === 'false') return 'Must not turn off certificate checks in production';
  if (flag('ignoreTLS') === 'true') return 'Must not set ignoreTLS in production';
  if (url.protocol === 'smtps:' && flag('secure') !== 'false') return null;
  if (url.protocol === 'smtp:' && flag('requireTLS') === 'true') return null;
  return 'Must be smtps://, or smtp:// with ?requireTLS=true, in production';
}
