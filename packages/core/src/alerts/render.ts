import { FAILURE_REASON_TEXT } from '@watchdog/shared';
import type { AlertKind, AlertPayload } from './enqueue';

/**
 * A message before it is put into one provider's format (section M7 step 6). Every text here may contain
 * user-controlled values (monitor names, URLs, server messages); each format escapes them its own way.
 */
export type AlertMessage = {
  title: string;
  lines: string[];
  links: { label: string; url: string }[];
};

export type RenderContext = {
  /** The account's IANA time zone; every time is shown in it, with the zone. */
  timeZone: string;
  appUrl: string;
  /** When the event was created: durations are "as of the event", not as of a retry. */
  at: Date;
};

const time = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZoneName: 'short',
  }).format(new Date(iso));

const day = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat('en-IN', { timeZone, day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso));

/** "40 s", "11 min", "2 h 5 min", "3 d 4 h". Minutes are rounded down, never up. */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 === 0 ? `${h} h` : `${h} h ${min % 60} min`;
  const d = Math.floor(h / 24);
  return h % 24 === 0 ? `${d} d` : `${d} d ${h % 24} h`;
}

/** "2.4 s" or "850 ms". */
function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

function reasonText(p: AlertPayload): string {
  return p.check?.message ?? FAILURE_REASON_TEXT[p.incident?.cause ?? p.check?.reason ?? 'unknown'];
}

/** Renders one alert event. Pure: the same payload and context always give the same message. */
export function renderAlert(kind: AlertKind, p: AlertPayload, ctx: RenderContext): AlertMessage {
  const name = p.monitor.name;
  const tz = ctx.timeZone;
  const incidentLink = p.incident
    ? [{ label: 'View the incident', url: `${ctx.appUrl}/incidents/${p.incident.id}` }]
    : [{ label: 'View the monitor', url: `${ctx.appUrl}/monitors/${p.monitor.id}` }];
  const url = p.monitor.url ? [`URL: ${p.monitor.url}`] : [];

  switch (kind) {
    case 'down':
      return {
        title: `[DOWN] ${name}`,
        lines: [
          ...url,
          `Reason: ${reasonText(p)}`,
          ...(p.incident ? [`Down since: ${time(p.incident.startedAt, tz)}`] : []),
        ],
        links: incidentLink,
      };
    case 'recovered': {
      const i = p.incident;
      const down = i?.resolvedAt ? formatDuration(Date.parse(i.resolvedAt) - Date.parse(i.startedAt)) : null;
      return {
        title: down ? `[RECOVERED] ${name}, down for ${down}` : `[RECOVERED] ${name}`,
        lines: [
          ...url,
          ...(i ? [`Down from ${time(i.startedAt, tz)} to ${i.resolvedAt ? time(i.resolvedAt, tz) : 'now'}`] : []),
          ...(i ? [`Cause: ${FAILURE_REASON_TEXT[i.cause]}`] : []),
        ],
        links: incidentLink,
      };
    }
    case 'reminder': {
      const since = p.incident ? formatDuration(ctx.at.getTime() - Date.parse(p.incident.startedAt)) : null;
      return {
        title: since ? `[STILL DOWN] ${name}, ${since}` : `[STILL DOWN] ${name}`,
        lines: [
          ...url,
          `Reason: ${reasonText(p)}`,
          ...(p.incident ? [`Down since: ${time(p.incident.startedAt, tz)}`] : []),
          'Acknowledge the incident to stop these reminders.',
        ],
        links: incidentLink,
      };
    }
    case 'ssl_expiring': {
      const c = p.certificate;
      const host = hostOf(p.monitor.url) ?? name;
      const when = !c ? 'soon' : c.daysLeft <= 0 ? 'today' : c.daysLeft === 1 ? 'in 1 day' : `in ${c.daysLeft} days`;
      return {
        title: `[CERTIFICATE] ${host} expires ${when}`,
        lines: [
          `Monitor: ${name}`,
          ...(c ? [`Expires on: ${day(c.validTo, tz)}`] : []),
          ...(c?.issuer ? [`Issuer: ${c.issuer}`] : []),
          'Renew the certificate before it expires, or visitors will see a security warning.',
        ],
        links: [{ label: 'View the monitor', url: `${ctx.appUrl}/monitors/${p.monitor.id}` }],
      };
    }
    case 'domain_expiring': {
      const d = p.domain;
      const name = d?.name ?? hostOf(p.monitor.url) ?? p.monitor.name;
      const when = !d ? 'soon' : d.daysLeft <= 0 ? 'today' : d.daysLeft === 1 ? 'in 1 day' : `in ${d.daysLeft} days`;
      return {
        title: `[DOMAIN] ${name} expires ${when}`,
        lines: [
          `Monitor: ${p.monitor.name}`,
          ...(d ? [`Expires on: ${day(d.expiresAt, tz)}`] : []),
          ...(d?.registrar ? [`Registrar: ${d.registrar}`] : []),
          'Renew the domain before it expires, or the site and its email stop working.',
        ],
        links: [{ label: 'View the monitor', url: `${ctx.appUrl}/monitors/${p.monitor.id}` }],
      };
    }
    case 'slow': {
      const recent = p.slow?.recentMs ?? (p.check?.totalMs != null ? [p.check.totalMs] : []);
      const average = recent.length > 0 ? recent.reduce((a, b) => a + b, 0) / recent.length : null;
      return {
        title: average === null ? `[SLOW] ${name}` : `[SLOW] ${name} averaging ${formatMs(average)}`,
        lines: [
          ...url,
          ...(p.slow?.thresholdMs != null ? [`Slow threshold: ${formatMs(p.slow.thresholdMs)}`] : []),
          ...(recent.length > 0 ? [`Recent response times: ${recent.map(formatMs).join(', ')}`] : []),
        ],
        links: [{ label: 'View the monitor', url: `${ctx.appUrl}/monitors/${p.monitor.id}` }],
      };
    }
  }
}

/** One message for many monitors going down (or recovering) at once: "[DOWN] 7 monitors are down: …". */
export function renderSummary(kind: 'down' | 'recovered', names: readonly string[], appUrl: string): AlertMessage {
  const shown = names.slice(0, 3).join(', ');
  const more = names.length > 3 ? ` and ${names.length - 3} more` : '';
  return kind === 'down'
    ? {
        title: `[DOWN] ${names.length} monitors are down: ${shown}${more}`,
        lines: ['Several monitors failed at the same time; this message stands for all of them.'],
        links: [{ label: 'Open the dashboard', url: `${appUrl}/dashboard` }],
      }
    : {
        title: `[RECOVERED] ${names.length} monitors are back up: ${shown}${more}`,
        lines: ['Several monitors recovered at the same time; this message stands for all of them.'],
        links: [{ label: 'Open the dashboard', url: `${appUrl}/dashboard` }],
      };
}

/**
 * The message of a channel test. A confirmation email goes to an address someone typed, perhaps a
 * stranger's, so it carries none of the requester's text and says how to ignore it.
 */
export function renderChannelTest(label: string, verifyUrl: string | null): AlertMessage {
  if (verifyUrl) {
    return {
      title: '[Watchdog] Confirm this address for alerts',
      lines: [
        'Someone asked Watchdog to send website monitoring alerts to this email address.',
        'Confirm it to start receiving them. No alerts are sent here until the address is confirmed.',
        "If you didn't ask for this, you can ignore this email.",
      ],
      links: [{ label: 'Confirm this address', url: verifyUrl }],
    };
  }
  return {
    title: '[TEST] Watchdog alerts work here',
    lines: [
      `This is a test message for the alert channel "${label}".`,
      'Alerts for the monitors you attach to it will arrive like this.',
    ],
    links: [],
  };
}

/** Told to the owner through another route when a channel keeps failing (guarantee 11). */
export function renderChannelBroken(label: string, lastError: string | null, appUrl: string): AlertMessage {
  return {
    title: `[ACTION NEEDED] Alerts to "${label}" are failing`,
    lines: [
      `Watchdog couldn't deliver alerts to your channel "${label}" several times in a row.`,
      ...(lastError ? [`Last error: ${lastError}`] : []),
      'Until it is fixed, alerts for the monitors using it will not arrive there.',
    ],
    links: [{ label: 'Check your channels', url: `${appUrl}/channels` }],
  };
}

export function withFeedback(message: AlertMessage, url: string): AlertMessage {
  return { ...message, links: [...message.links, { label: 'Was this alert useful?', url }] };
}

// Formats. Each puts the same message into one provider's shape, escaping user text for that format.

export function toPlainText(m: AlertMessage): string {
  const links = m.links.map((l) => `${l.label}: ${l.url}`);
  return [m.title, '', ...m.lines, ...(links.length > 0 ? ['', ...links] : [])].join('\n');
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function toEmail(m: AlertMessage): { subject: string; text: string; html: string } {
  const html = [
    `<p><strong>${escapeHtml(m.title)}</strong></p>`,
    ...m.lines.map((l) => `<p>${escapeHtml(l)}</p>`),
    ...m.links.map((l) => `<p><a href="${escapeHtml(l.url)}">${escapeHtml(l.label)}</a></p>`),
  ].join('\n');
  // Subjects are a single header line: never let a CR or LF from a monitor name through.
  return { subject: m.title.replace(/[\r\n]+/g, ' ').slice(0, 200), text: toPlainText(m), html };
}

/** Slack treats `<…>` as links and mentions (`<!channel>`); escaping its three characters disarms them. */
export function escapeSlack(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function toSlack(m: AlertMessage): { text: string } {
  return { text: escapeSlack(toPlainText(m)).slice(0, 3000) };
}

/**
 * Discord renders markdown, so text from users and from monitored servers is escaped: a server answering
 * `[Log in](https://phish.example)` must show as text, not as a clickable link. Headings and lists only
 * start a line, and every line we write starts with our own label, so `#` and `-` need escaping there only.
 */
export function escapeDiscord(s: string): string {
  return s.replace(/[\\*_~`|>[\]()]/g, '\\$&').replace(/^([#-])/, '\\$1');
}

/** No mentions are ever parsed: a monitor named "@everyone" must not ping a whole server. */
export function toDiscord(m: AlertMessage): { content: string; allowed_mentions: { parse: never[] } } {
  const links = m.links.map((l) => `${l.label}: ${l.url}`); // our own labels and URLs, left clickable
  const content = [
    escapeDiscord(m.title),
    '',
    ...m.lines.map(escapeDiscord),
    ...(links.length > 0 ? ['', ...links] : []),
  ]
    .join('\n')
    .slice(0, 2000);
  return { content, allowed_mentions: { parse: [] } };
}

/** Sent without parse_mode, so Telegram shows it as plain text and no markup in user values applies. */
export function toTelegramText(m: AlertMessage): string {
  return toPlainText(m).slice(0, 4096);
}
