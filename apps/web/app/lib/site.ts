import { PUBLIC_PAGES, type PublicPath } from './public-pages';

/**
 * Build-time settings for the public site. Both are public by nature (they end up in the HTML), so VITE_
 * variables are right for them; never put a secret in one (section 16.9).
 */
/** The site's own origin, for absolute links in the sitemap and Open Graph tags. */
export const SITE_URL = (import.meta.env.VITE_SITE_URL || 'http://localhost:5173').replace(/\/+$/, '');
/** The slug of our own public status page, shown live on the landing page. Unset: the widget is hidden. */
export const STATUS_SLUG: string | null = import.meta.env.VITE_STATUS_SLUG || null;

/** What WatchdogBot sends as its User-Agent. Keep in step with the worker's PROBE_USER_AGENT. */
export const BOT_USER_AGENT = `WatchdogBot/1.0 (+${SITE_URL}/bot)`;
/** The checking server's public addresses (VITE_BOT_IPS, comma-separated), set at build time once it exists. */
export const BOT_IPS: readonly string[] = (import.meta.env.VITE_BOT_IPS ?? '')
  .split(',')
  .map((ip) => ip.trim())
  .filter(Boolean);
/** Shown at the top of each legal page. */
export const LEGAL_UPDATED = '9 December 2026';

/** <title>, description and Open Graph tags for one of the pre-rendered pages. */
export function pageMeta(path: PublicPath) {
  const page = PUBLIC_PAGES.find((p) => p.path === path) ?? PUBLIC_PAGES[0];
  const url = `${SITE_URL}${page.path === '/' ? '/' : page.path}`;
  return [
    { title: page.title },
    { name: 'description', content: page.description },
    { property: 'og:title', content: page.title },
    { property: 'og:description', content: page.description },
    { property: 'og:type', content: 'website' },
    { property: 'og:url', content: url },
    { property: 'og:site_name', content: 'Watchdog' },
    { name: 'twitter:card', content: 'summary' },
    { tagName: 'link', rel: 'canonical', href: url },
  ];
}
