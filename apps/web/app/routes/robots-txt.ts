import { SITE_URL } from '~/lib/site';

// Pre-rendered to build/client/robots.txt (section M10 step 1). Signed-in pages and the API are of no use
// to a search engine; status pages are left to their own noindex tag.
export function loader() {
  const body = [
    'User-agent: *',
    'Disallow: /api/',
    'Disallow: /dashboard',
    'Disallow: /monitors/',
    'Disallow: /incidents',
    'Disallow: /channels',
    'Disallow: /maintenance',
    'Disallow: /status-pages',
    'Disallow: /settings',
    'Disallow: /links/',
    '',
    `Sitemap: ${SITE_URL}/sitemap.xml`,
    '',
  ].join('\n');
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}
