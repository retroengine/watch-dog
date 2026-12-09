import { describe, expect, it } from 'vitest';
import type { AlertPayload } from './enqueue';
import {
  escapeDiscord,
  formatDuration,
  renderAlert,
  renderSummary,
  toDiscord,
  toEmail,
  toPlainText,
  toSlack,
  toTelegramText,
  withFeedback,
} from './render';

const APP = 'https://watchdog.example.in';
// The worked example of section 4.4: down from 10:05:00 to 10:16:10 IST.
const startedAt = '2026-10-22T04:35:00.000Z';
const resolvedAt = '2026-10-22T04:46:10.000Z';
const ctx = { timeZone: 'Asia/Kolkata', appUrl: APP, at: new Date('2026-10-22T04:36:10.000Z') };

const monitor = { id: 'm-1', name: 'Shop homepage', url: 'https://shop.example.in/' };
const incident = {
  id: 'i-1',
  startedAt,
  confirmedAt: '2026-10-22T04:36:10.000Z',
  resolvedAt: null,
  cause: 'timeout' as const,
};
const failedCheck = {
  at: '2026-10-22T04:36:10.000Z',
  ok: false,
  reason: 'timeout' as const,
  message: "The server didn't respond within 10 seconds.",
  statusCode: null,
  totalMs: 10000,
};

describe('renderAlert', () => {
  it('renders "down" with the URL, the plain reason, the start in the user’s zone and the incident link', () => {
    const m = renderAlert('down', { monitor, incident, check: failedCheck }, ctx);
    expect(m.title).toBe('[DOWN] Shop homepage');
    expect(m.lines).toEqual([
      'URL: https://shop.example.in/',
      "Reason: The server didn't respond within 10 seconds.",
      'Down since: 22 Oct 2026, 10:05 IST',
    ]);
    expect(m.links).toEqual([{ label: 'View the incident', url: `${APP}/incidents/i-1` }]);
  });

  it('falls back to the reason’s plain text when the check has no message', () => {
    const m = renderAlert('down', { monitor, incident: { ...incident, cause: 'dns' } }, ctx);
    expect(m.lines).toContain("Reason: The domain name couldn't be found.");
  });

  it('renders "recovered" with the duration from the first failure to the first success', () => {
    const p: AlertPayload = { monitor, incident: { ...incident, resolvedAt } };
    const m = renderAlert('recovered', p, ctx);
    expect(m.title).toBe('[RECOVERED] Shop homepage, down for 11 min');
    expect(m.lines).toContain('Down from 22 Oct 2026, 10:05 IST to 22 Oct 2026, 10:16 IST');
  });

  it('renders a reminder with how long it has been down at the time of the event, and how to stop it', () => {
    const at = new Date(Date.parse(startedAt) + 45 * 60_000);
    const m = renderAlert('reminder', { monitor, incident }, { ...ctx, at });
    expect(m.title).toBe('[STILL DOWN] Shop homepage, 45 min');
    expect(m.lines).toContain('Acknowledge the incident to stop these reminders.');
  });

  it('renders a certificate warning with the host, the days left, the expiry date and the issuer', () => {
    const certificate = { daysLeft: 7, threshold: 7, validTo: '2026-10-29T20:00:00.000Z', issuer: "O=Let's Encrypt" };
    const m = renderAlert('ssl_expiring', { monitor, certificate }, ctx);
    expect(m.title).toBe('[CERTIFICATE] shop.example.in expires in 7 days');
    // 20:00 UTC on the 29th is already the 30th in India.
    expect(m.lines).toContain('Expires on: 30 Oct 2026');
    expect(m.lines).toContain("Issuer: O=Let's Encrypt");
    expect(renderAlert('ssl_expiring', { monitor, certificate: { ...certificate, daysLeft: 1 } }, ctx).title).toBe(
      '[CERTIFICATE] shop.example.in expires in 1 day',
    );
  });

  it('renders a slow alert with the streak’s average, the threshold and the values', () => {
    const m = renderAlert('slow', { monitor, slow: { thresholdMs: 2000, recentMs: [2200, 2400, 2600] } }, ctx);
    expect(m.title).toBe('[SLOW] Shop homepage averaging 2.4 s');
    expect(m.lines).toEqual([
      'URL: https://shop.example.in/',
      'Slow threshold: 2.0 s',
      'Recent response times: 2.2 s, 2.4 s, 2.6 s',
    ]);
  });

  it('shows times in UTC for an account in UTC, still with the zone', () => {
    const m = renderAlert('down', { monitor, incident }, { ...ctx, timeZone: 'UTC' });
    expect(m.lines).toContain('Down since: 22 Oct 2026, 04:35 UTC');
  });
});

describe('formatDuration', () => {
  it('rounds down and reads naturally', () => {
    expect(formatDuration(40_000)).toBe('40 s');
    expect(formatDuration(670_000)).toBe('11 min');
    expect(formatDuration(3600_000)).toBe('1 h');
    expect(formatDuration(3900_000)).toBe('1 h 5 min');
    expect(formatDuration(28 * 3600_000)).toBe('1 d 4 h');
    expect(formatDuration(-5)).toBe('0 s');
  });
});

describe('renderSummary', () => {
  it('names the first three monitors and counts the rest', () => {
    const names = ['Shop', 'API', 'Blog', 'Docs', 'Status', 'Admin', 'CDN'];
    expect(renderSummary('down', names, APP).title).toBe('[DOWN] 7 monitors are down: Shop, API, Blog and 4 more');
    expect(renderSummary('recovered', ['Shop', 'API', 'Blog'], APP).title).toBe(
      '[RECOVERED] 3 monitors are back up: Shop, API, Blog',
    );
  });
});

describe('formats', () => {
  const hostile = { ...monitor, name: '<!channel> @everyone <b>x</b> & <https://evil.example|click>' };
  const message = withFeedback(renderAlert('down', { monitor: hostile, incident }, ctx), `${APP}/links/feedback?t=abc`);

  it('ends every message with the feedback link', () => {
    expect(toPlainText(message).split('\n').at(-1)).toBe(`Was this alert useful?: ${APP}/links/feedback?t=abc`);
  });

  it('escapes Slack’s three characters so a name can’t create mentions or links', () => {
    const { text } = toSlack(message);
    expect(text).not.toContain('<!channel>');
    expect(text).not.toContain('<https://evil');
    expect(text).toContain('&lt;!channel&gt; @everyone &lt;b&gt;x&lt;/b&gt; &amp; &lt;https://evil.example|click&gt;');
  });

  it('escapes Discord markdown in user and server text, but keeps our own links clickable', () => {
    const phish = renderAlert(
      'down',
      { monitor, incident, check: { ...failedCheck, message: '[Log in](https://phish.example) **now** `x`' } },
      ctx,
    );
    const { content } = toDiscord(withFeedback(phish, `${APP}/links/feedback?token=a_b-c`));
    expect(content).toContain('Reason: \\[Log in\\]\\(https://phish.example\\) \\*\\*now\\*\\* \\`x\\`');
    expect(content).toContain(`Was this alert useful?: ${APP}/links/feedback?token=a_b-c`);
    expect(escapeDiscord('# heading')).toBe('\\# heading');
  });

  it('never lets Discord parse mentions, and stays within its 2000-character limit', () => {
    const body = toDiscord({ ...message, lines: ['x'.repeat(5000)] });
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.content.length).toBe(2000);
  });

  it('escapes HTML in email and keeps the subject on one line', () => {
    const email = toEmail(message);
    expect(email.html).not.toContain('<b>');
    expect(email.html).toContain('&#60;b&#62;x&#60;/b&#62;');
    expect(email.text).toBe(toPlainText(message));
    const injected = toEmail({ ...message, title: '[DOWN] a\r\nBcc: victim@example.com' });
    expect(injected.subject).toBe('[DOWN] a Bcc: victim@example.com');
  });

  it('sends Telegram plain text within its 4096-character limit', () => {
    expect(toTelegramText({ ...message, lines: ['y'.repeat(9000)] }).length).toBe(4096);
  });
});
