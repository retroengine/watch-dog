import type { Config } from '@react-router/dev/config';

// SPA for the app, static HTML for marketing pages (section 12.3).
// The build writes build/client/__spa-fallback.html; the server serves it for every
// path that isn't pre-rendered (M12). More pages join this list as M10 builds them.
export default {
  ssr: false,
  prerender: ['/'],
} satisfies Config;
