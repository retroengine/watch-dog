import { PUBLIC_PAGES } from '~/lib/public-pages';
import { SITE_URL } from '~/lib/site';

// Pre-rendered to build/client/sitemap.xml (section M10 step 1): the marketing pages and nothing else.
export function loader() {
  const urls = PUBLIC_PAGES.map((p) => `  <url><loc>${SITE_URL}${p.path}</loc></url>`).join('\n');
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
  return new Response(body, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
}
