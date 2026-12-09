// CI check for section M10's build: `react-router build` wrote HTML for every pre-rendered path, each page
// contains its own title and real content (not an empty SPA shell), and no signed-in page was pre-rendered.
// Run after `pnpm --filter @watchdog/web build`.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PRERENDERED_FILES, PUBLIC_PAGES } from '../app/lib/public-pages';

const client = join(import.meta.dirname, '..', 'build', 'client');
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const problems: string[] = [];

for (const page of PUBLIC_PAGES) {
  const file = join(client, page.path, 'index.html');
  if (!existsSync(file)) {
    problems.push(`${page.path}: no ${file}`);
    continue;
  }
  const html = readFileSync(file, 'utf8');
  if (!html.includes(`<title>${escapeHtml(page.title)}</title>`))
    problems.push(`${page.path}: title "${page.title}" missing`);
  if (!html.includes(`content="${escapeHtml(page.description)}"`)) problems.push(`${page.path}: description missing`);
  // Pre-rendered means the content is in the HTML: an <h1> inside <main>, not just a script tag.
  if (!/<main[^>]*>[\s\S]*<h1[\s>]/.test(html)) problems.push(`${page.path}: no <h1> inside <main>`);
}

for (const path of PRERENDERED_FILES) {
  if (!existsSync(join(client, path))) problems.push(`${path}: not written`);
}

if (!existsSync(join(client, '__spa-fallback.html'))) problems.push('the SPA fallback was not written');

// Signed-in pages must come from the SPA fallback: pre-rendering them would bake a signed-out shell in.
for (const path of ['dashboard', 'settings', 'channels', 'maintenance', 'status-pages', 'sign-in', 'status']) {
  if (existsSync(join(client, path, 'index.html')))
    problems.push(`/${path} was pre-rendered but needs a session or data`);
}

if (problems.length > 0) {
  console.error(`Pre-render check failed:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`Pre-render check passed: ${PUBLIC_PAGES.length} pages and ${PRERENDERED_FILES.length} files.`);
