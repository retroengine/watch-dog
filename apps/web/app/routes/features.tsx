import type { Route } from './+types/features';
import { Feature, PageIntro } from '~/components/marketing';
import { ButtonLink } from '~/components/ui';
import { pageMeta } from '~/lib/site';

export function meta(): Route.MetaDescriptors {
  return pageMeta('/features');
}

const GROUPS = [
  {
    heading: 'Checks',
    items: [
      [
        'HTTP and HTTPS',
        'GET, HEAD, POST, PUT, PATCH or DELETE, with your own headers and body. Secret headers are encrypted and never shown again.',
      ],
      [
        'Expected responses',
        'Status codes or ranges (200, 2xx, 200-299), a keyword that must or must not appear, and JSON assertions on any field.',
      ],
      ['Redirects', 'Followed up to a limit you set, each hop checked again, with an optional final URL to expect.'],
      [
        'Timing',
        'Every check records DNS, connect, TLS, server and download time, so you can see which part got slow.',
      ],
      ['Certificates', 'A warning 7, 14 or 30 days before your TLS certificate expires.'],
    ],
  },
  {
    heading: 'Alerts',
    items: [
      [
        'Confirmed, not noisy',
        'An outage is confirmed after a number of failed checks you choose (three by default), retried 30 seconds apart.',
      ],
      ['Our network, not your site', 'If our own connection has trouble, timeouts are not counted against you.'],
      ['Channels', 'Email, Telegram, Discord, Slack and signed webhooks. Each channel is tested before it can alert.'],
      ['Reminders', 'Optional reminders while an outage lasts, until someone acknowledges it.'],
      ['Slow responses', 'An alert when responses stay slower than a threshold you set.'],
    ],
  },
  {
    heading: 'Numbers you can trust',
    items: [
      ['Uptime in time', 'Measured from incidents, minus pauses and maintenance, never by counting checks.'],
      ['Percentiles', 'p50, p95 and p99 response times, summed from histograms rather than averaged.'],
      [
        'Apdex and error budgets',
        'A satisfaction score for response times, and how much downtime your target still allows.',
      ],
      ['Your time zone', 'Daily bars and every time shown in your zone, with the zone written next to it.'],
    ],
  },
  {
    heading: 'Sharing',
    items: [
      [
        'Status pages',
        'A public page with the components you pick, under names you choose. No URLs or error details are ever shown.',
      ],
      ['Badges', 'A status or 30-day uptime badge for a README, behind a random link you can turn off.'],
      ['Maintenance windows', 'Planned work sends no alerts and is left out of your uptime.'],
      ['Live dashboard', 'Status changes appear within seconds, without reloading.'],
    ],
  },
] as const;

// Framework-required default export, pre-rendered (section M10 step 1).
export default function Features() {
  return (
    <>
      <PageIntro eyebrow="Features" title="Everything a small team needs to know its sites are up">
        Built for agencies, freelancers and small product teams. Here is what Watchdog does, and what it doesn't.
      </PageIntro>
      <div className="mx-auto max-w-6xl space-y-14 px-4 pb-16 sm:px-6">
        {GROUPS.map((g) => (
          <section key={g.heading} aria-labelledby={`h-${g.heading}`}>
            <h2 id={`h-${g.heading}`} className="text-xl font-semibold">
              {g.heading}
            </h2>
            <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {g.items.map(([title, text]) => (
                <Feature key={title} title={title}>
                  {text}
                </Feature>
              ))}
            </div>
          </section>
        ))}

        <section aria-labelledby="limits-heading" className="rounded-2xl border border-border bg-surface p-6">
          <h2 id="limits-heading" className="text-xl font-semibold">
            Honest limits
          </h2>
          <ul className="mt-4 space-y-2 text-muted">
            <li>Checks run from one location, so a regional network problem can look like an outage.</li>
            <li>Pages are fetched as raw HTML. JavaScript is not run, so content built in the browser isn't seen.</li>
            <li>The free plan checks each monitor at most every 5 minutes.</li>
          </ul>
        </section>

        <div className="flex flex-wrap gap-3">
          <ButtonLink to="/sign-up" variant="primary">
            Start monitoring free
          </ButtonLink>
          <ButtonLink to="/pricing">See the plan</ButtonLink>
        </div>
      </div>
    </>
  );
}
