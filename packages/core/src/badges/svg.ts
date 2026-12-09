/**
 * Badge colours: a fixed palette, never from input (section M10 step 6). Dark enough that white text on
 * them meets WCAG AA contrast.
 */
export const BADGE_COLORS = {
  green: '#2e7d32',
  yellow: '#8a6100',
  red: '#c62828',
  grey: '#5f6368',
  blue: '#1565c0',
} as const;
export type BadgeColor = keyof typeof BADGE_COLORS;

/** Longest label drawn; a 100-character monitor name would make a 600-pixel badge. */
const MAX_LABEL = 40;

// XML 1.0 forbids C0 control characters other than tab, LF and CR; one would make the whole SVG invalid.
// eslint-disable-next-line no-control-regex -- the point is to remove control characters
const XML_INVALID = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g;

function clip(s: string): string {
  const clean = s.replace(XML_INVALID, '');
  const chars = [...clean];
  return chars.length > MAX_LABEL ? `${chars.slice(0, MAX_LABEL - 1).join('')}…` : clean;
}

/**
 * A flat two-part badge. SVG is code: every piece of text is escaped for XML (a monitor named `<script>`
 * becomes `&#60;script&#62;`), and widths come from the unescaped length.
 */
export function badgeSvg(label: string, value: string, color: BadgeColor): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const l = clip(label);
  const v = clip(value);
  const lw = 6 * [...l].length + 12;
  const vw = 6 * [...v].length + 12;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${lw + vw}" height="20" role="img" aria-label="${esc(l)}: ${esc(v)}">` +
    `<title>${esc(l)}: ${esc(v)}</title>` +
    `<rect width="${lw}" height="20" fill="#555"/><rect x="${lw}" width="${vw}" height="20" fill="${BADGE_COLORS[color]}"/>` +
    `<g fill="#fff" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11" text-anchor="middle">` +
    `<text x="${lw / 2}" y="14">${esc(l)}</text><text x="${lw + vw / 2}" y="14">${esc(v)}</text></g></svg>`
  );
}

/** "99.95%": rounded down, so any downtime at all never shows as 100%. */
export function uptimeLabel(uptime: number | null): string {
  if (uptime === null) return 'no data';
  if (uptime >= 1) return '100%';
  return `${(Math.floor(uptime * 10_000) / 100).toFixed(2)}%`;
}

export function uptimeColor(uptime: number | null): BadgeColor {
  if (uptime === null) return 'grey';
  if (uptime >= 0.999) return 'green';
  return uptime >= 0.99 ? 'yellow' : 'red';
}
