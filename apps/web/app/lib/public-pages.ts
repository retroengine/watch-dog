/**
 * The pre-rendered marketing pages (section M10 step 1). One list feeds the build's `prerender` option,
 * each page's <title> and description, the sitemap, and the CI check that every page was written with its
 * title. Plain data with no imports: react-router.config.ts loads it in Node, outside Vite.
 */
export const PUBLIC_PAGES = [
  {
    path: '/',
    title: 'Watchdog: website and API monitoring',
    description:
      'Watchdog checks your websites and APIs around the clock and alerts you by email, Telegram, Discord, Slack or webhook the moment something breaks.',
  },
  {
    path: '/features',
    title: 'Features | Watchdog',
    description:
      'HTTP checks with timing for every phase, keyword and JSON assertions, SSL expiry warnings, confirmed alerts, maintenance windows, status pages and badges.',
  },
  {
    path: '/pricing',
    title: 'Pricing | Watchdog',
    description: 'Watchdog is free: 20 monitors, checks every 5 minutes, every alert channel and a public status page.',
  },
  {
    path: '/services',
    title: 'Web development services | Watchdog',
    description:
      'We build fast, accessible websites and web apps, then watch over them with Watchdog. Tell us about your project.',
  },
  {
    path: '/bot',
    title: 'WatchdogBot | Watchdog',
    description:
      'What WatchdogBot is, how it identifies itself, what one check does, and how to ask us to stop checking your site.',
  },
  {
    path: '/legal/terms',
    title: 'Terms of service | Watchdog',
    description: 'The terms for using Watchdog.',
  },
  {
    path: '/legal/privacy',
    title: 'Privacy policy | Watchdog',
    description: 'What Watchdog stores, how long it keeps it, and how to delete your data.',
  },
  {
    path: '/legal/acceptable-use',
    title: 'Acceptable use | Watchdog',
    description: 'Only monitor sites you are authorised to monitor. What Watchdog may not be used for.',
  },
] as const;

export type PublicPath = (typeof PUBLIC_PAGES)[number]['path'];

/** Files written at build time next to the pages. */
export const PRERENDERED_FILES = ['/robots.txt', '/sitemap.xml'] as const;
