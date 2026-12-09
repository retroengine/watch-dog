import { Link } from 'react-router';
import type { Route } from './+types/home';
import { LiveStatusWidget } from '~/components/live-status-widget';
import { Feature } from '~/components/marketing';
import { ButtonLink } from '~/components/ui';
import { pageMeta, STATUS_SLUG } from '~/lib/site';

export function meta(): Route.MetaDescriptors {
  return pageMeta('/');
}

const STEPS = [
  {
    title: 'Add a URL',
    text: 'Paste the address, pick how often to check (every 5 minutes on the free plan) and where alerts should go.',
  },
  {
    title: 'We check and confirm',
    text: 'Each check times DNS, connection, TLS, the server and the download. A failure is retried before anyone is woken up, so a single blip never pages you.',
  },
  {
    title: 'You hear about it',
    text: 'Email, Telegram, Discord, Slack or a signed webhook the moment an outage is confirmed, and again when it recovers, with how long it lasted.',
  },
];

// Framework-required default export: the landing page, pre-rendered (section M10 step 1).
export default function Home() {
  return (
    <>
      <section className="mx-auto grid max-w-6xl items-center gap-10 px-4 py-16 sm:px-6 sm:py-24 lg:grid-cols-[1.2fr_1fr]">
        <div className="space-y-6">
          <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
            Know your site is down before your customers do.
          </h1>
          <p className="max-w-xl text-lg text-muted">
            Watchdog checks your websites and APIs around the clock, measures every phase of each request, and alerts
            you the moment something breaks. We build websites for clients too, and Watchdog is how we keep an eye on
            them after launch.
          </p>
          <div className="flex flex-wrap gap-3">
            <ButtonLink to="/sign-up" variant="primary">
              Start monitoring free
            </ButtonLink>
            <ButtonLink to="/services">Have us build your site</ButtonLink>
          </div>
        </div>
        {STATUS_SLUG ? <LiveStatusWidget slug={STATUS_SLUG} /> : <ExampleAlert />}
      </section>

      <section aria-labelledby="how-heading" className="border-y border-border bg-surface">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <h2 id="how-heading" className="text-2xl font-semibold tracking-tight">
            How it works
          </h2>
          <ol className="mt-8 grid gap-6 sm:grid-cols-3">
            {STEPS.map((s, i) => (
              <li key={s.title} className="space-y-2">
                <span className="num inline-flex h-8 w-8 items-center justify-center rounded-full bg-accent-soft text-sm font-semibold text-accent">
                  {i + 1}
                </span>
                <h3 className="font-medium">{s.title}</h3>
                <p className="text-sm text-muted">{s.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section aria-labelledby="features-heading" className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
        <h2 id="features-heading" className="text-2xl font-semibold tracking-tight">
          What you get
        </h2>
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Feature title="Honest uptime">
            Measured in time from incidents, not by counting checks, with daily bars in your time zone.
          </Feature>
          <Feature title="Where the time goes">
            p50, p95 and p99 response times and a breakdown of DNS, connect, TLS, server and download.
          </Feature>
          <Feature title="Checks that mean it">
            Expected status codes, keywords and JSON assertions, so a 200 with an error page still counts as down.
          </Feature>
          <Feature title="Certificates">A warning before your TLS certificate expires, not after.</Feature>
          <Feature title="Maintenance windows">Planned work stays quiet and doesn't count against your uptime.</Feature>
          <Feature title="Status pages and badges">
            A public page for your customers and a badge for your README, showing only what you choose.
          </Feature>
        </div>
        <p className="mt-8">
          <Link to="/features" className="font-medium text-accent underline underline-offset-4">
            All features and limits
          </Link>
        </p>
      </section>

      <section className="border-t border-border bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-6 px-4 py-14 sm:px-6">
          <div className="max-w-xl space-y-2">
            <h2 className="text-2xl font-semibold tracking-tight">We build it, then we watch over it.</h2>
            <p className="text-muted">
              Need a new website or web app? We design and build it, then monitor it with Watchdog from day one.
            </p>
          </div>
          <ButtonLink to="/services" variant="primary">
            Tell us about your project
          </ButtonLink>
        </div>
      </section>
    </>
  );
}

/** Shown when no status page is configured: what an alert looks like. Clearly labelled as an example. */
function ExampleAlert() {
  return (
    <figure className="rounded-2xl border border-border bg-surface p-5 shadow-sm">
      <figcaption className="text-xs font-medium tracking-wide text-muted uppercase">Example alert</figcaption>
      <div className="mt-3 space-y-2 text-sm">
        <p className="font-medium text-down">DOWN: Shop homepage</p>
        <p className="text-muted">https://shop.example.in/ timed out after 10 s, three checks in a row.</p>
        <p className="text-muted">Down since 10:05 IST. We will tell you when it is back.</p>
      </div>
    </figure>
  );
}
