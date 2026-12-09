import type { Config } from '@react-router/dev/config';
import { PRERENDERED_FILES, PUBLIC_PAGES } from './app/lib/public-pages';

// SPA for the app, static HTML for the public pages (section 12.3, M10 step 1). The build writes
// build/client/__spa-fallback.html; the server serves it for every path that isn't pre-rendered (M12).
// Only pages that look the same to everyone are listed: pre-rendering a signed-in page would bake a
// signed-out shell into it (section 16.9).
export default {
  ssr: false,
  prerender: [...PUBLIC_PAGES.map((p) => p.path), ...PRERENDERED_FILES],
} satisfies Config;
