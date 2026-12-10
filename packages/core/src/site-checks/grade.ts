import type { SecurityFinding, SecurityGrade } from '@watchdog/shared';

export type ResponseHeaders = Record<string, string | string[] | undefined>;

export type SecurityGradeResult = { grade: SecurityGrade; score: number; findings: SecurityFinding[] };

const HALF_YEAR_SECONDS = 180 * 86_400;

const one = (h: string | string[] | undefined): string | undefined => (Array.isArray(h) ? h.join(', ') : h)?.trim();
const all = (h: string | string[] | undefined): string[] => (h === undefined ? [] : Array.isArray(h) ? h : [h]);

/** A = 90+, B = 75+, C = 60+, D = 40+, F below (section M13 D). */
export function gradeFor(score: number): SecurityGrade {
  if (score >= 90) return 'A';
  if (score >= 75) return 'B';
  if (score >= 60) return 'C';
  if (score >= 40) return 'D';
  return 'F';
}

/**
 * The daily "quick hygiene check" of a site's response headers (section M13 D): not a security audit. Pure.
 * Node lower-cases header names. `https` is false when the final response wasn't over valid HTTPS, which is
 * an automatic F whatever the headers say.
 */
export function gradeSecurityHeaders(headers: ResponseHeaders, https: boolean): SecurityGradeResult {
  const findings: SecurityFinding[] = [];
  const add = (check: string, maxPoints: number, ok: boolean, message: string, fix: string) =>
    findings.push({ check, ok, points: ok ? maxPoints : 0, maxPoints, message, fix: ok ? null : fix });

  const hsts = one(headers['strict-transport-security']);
  const maxAge = Number(/max-age\s*=\s*"?(\d+)/i.exec(hsts ?? '')?.[1] ?? NaN);
  add(
    'Strict-Transport-Security',
    20,
    maxAge >= HALF_YEAR_SECONDS,
    hsts === undefined
      ? 'Missing: browsers may still try plain HTTP first.'
      : maxAge >= HALF_YEAR_SECONDS
        ? `max-age is ${maxAge} seconds.`
        : `max-age is ${Number.isNaN(maxAge) ? 'missing' : `${maxAge} seconds`}, under 180 days.`,
    'Send "Strict-Transport-Security: max-age=31536000; includeSubDomains".',
  );

  const csp = one(headers['content-security-policy']);
  const reportOnly = one(headers['content-security-policy-report-only']);
  add(
    'Content-Security-Policy',
    20,
    Boolean(csp),
    csp
      ? 'An enforced policy is set.'
      : reportOnly
        ? 'Only a report-only policy is set, which blocks nothing.'
        : 'Missing.',
    'Send a Content-Security-Policy, starting from "default-src \'self\'" and adding what the site needs.',
  );

  const frameAncestors = /(^|;)\s*frame-ancestors\s/i.test(csp ?? '');
  const xfo = one(headers['x-frame-options'])?.toUpperCase();
  add(
    'Clickjacking protection',
    15,
    frameAncestors || xfo === 'DENY' || xfo === 'SAMEORIGIN',
    frameAncestors
      ? 'CSP frame-ancestors is set.'
      : xfo
        ? `X-Frame-Options is "${xfo}".`
        : 'Other sites can show these pages in a frame.',
    'Add "frame-ancestors \'none\'" to the CSP, or send "X-Frame-Options: DENY".',
  );

  const cookies = all(headers['set-cookie']);
  const weak = cookies.filter((c) => !/;\s*secure\s*(;|$)/i.test(c) || !/;\s*samesite\s*=/i.test(c));
  add(
    'Cookies',
    15,
    weak.length === 0,
    cookies.length === 0
      ? 'No cookies are set.'
      : weak.length === 0
        ? 'Every cookie has Secure and SameSite.'
        : `${weak.length} of ${cookies.length} cookies lack Secure or SameSite.`,
    'Set every cookie with "Secure; SameSite=Lax" (or Strict).',
  );

  add(
    'X-Content-Type-Options',
    10,
    one(headers['x-content-type-options'])?.toLowerCase() === 'nosniff',
    one(headers['x-content-type-options']) ? `Set to "${one(headers['x-content-type-options'])}".` : 'Missing.',
    'Send "X-Content-Type-Options: nosniff".',
  );

  const referrer = one(headers['referrer-policy']);
  add(
    'Referrer-Policy',
    10,
    Boolean(referrer) && referrer?.toLowerCase() !== 'unsafe-url',
    referrer ? `Set to "${referrer}".` : 'Missing: full URLs may leak to other sites.',
    'Send "Referrer-Policy: strict-origin-when-cross-origin".',
  );

  add(
    'Permissions-Policy',
    5,
    Boolean(one(headers['permissions-policy'])),
    one(headers['permissions-policy']) ? 'Set.' : 'Missing.',
    'Send "Permissions-Policy: camera=(), microphone=(), geolocation=()", allowing what the site uses.',
  );

  const banners = [one(headers.server), one(headers['x-powered-by'])].filter((v): v is string => Boolean(v));
  const versioned = banners.filter((v) => /\d/.test(v));
  add(
    'Software versions',
    5,
    versioned.length === 0,
    versioned.length === 0
      ? 'No version numbers are shown.'
      : `Version numbers are shown: "${versioned.join('", "')}".`,
    'Remove version numbers from the Server and X-Powered-By headers.',
  );

  const score = findings.reduce((sum, f) => sum + f.points, 0);
  if (!https) {
    findings.unshift({
      check: 'HTTPS',
      ok: false,
      points: 0,
      maxPoints: 0,
      message: 'The site has no valid HTTPS, which is an automatic F.',
      fix: 'Serve the site over HTTPS with a valid certificate.',
    });
    return { grade: 'F', score, findings };
  }
  return { grade: gradeFor(score), score, findings };
}
