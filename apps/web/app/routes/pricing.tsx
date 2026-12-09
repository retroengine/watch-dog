import type { Route } from './+types/pricing';
import { CheckIcon } from '~/components/icons';
import { PageIntro } from '~/components/marketing';
import { ButtonLink } from '~/components/ui';
import { pageMeta } from '~/lib/site';

export function meta(): Route.MetaDescriptors {
  return pageMeta('/pricing');
}

// The Free plan's real limits, as seeded in migration 0001 (section 10.3).
const FREE = [
  '20 monitors',
  'Checks as often as every 5 minutes',
  'Email, Telegram, Discord, Slack and webhook alerts',
  '1 public status page',
  'README badges',
  'Maintenance windows',
  'Raw checks kept 30 days, daily history kept a year',
];

// Framework-required default export, pre-rendered (section M10 step 1).
export default function Pricing() {
  return (
    <>
      <PageIntro eyebrow="Pricing" title="Free while we grow">
        One plan, with real limits written down. A paid plan with more monitors and faster checks will come later.
      </PageIntro>
      <div className="mx-auto grid max-w-4xl gap-6 px-4 pb-20 sm:grid-cols-2 sm:px-6">
        <section aria-labelledby="free-heading" className="rounded-2xl border-2 border-accent bg-surface p-6">
          <h2 id="free-heading" className="text-lg font-semibold">
            Free
          </h2>
          <p className="mt-2">
            <span className="text-4xl font-semibold">₹0</span> <span className="text-muted">per month</span>
          </p>
          <ul className="mt-6 space-y-3 text-sm">
            {FREE.map((f) => (
              <li key={f} className="flex gap-2">
                <CheckIcon className="mt-0.5 shrink-0 text-up" />
                {f}
              </li>
            ))}
          </ul>
          <ButtonLink to="/sign-up" variant="primary" className="mt-8 w-full">
            Start monitoring free
          </ButtonLink>
        </section>
        <section aria-labelledby="pro-heading" className="rounded-2xl border border-dashed border-border p-6">
          <h2 id="pro-heading" className="text-lg font-semibold">
            Pro
          </h2>
          <p className="mt-2 text-muted">Coming later</p>
          <p className="mt-6 text-sm text-muted">
            More monitors, shorter intervals and more status pages. If you need those now, tell us what for and we will
            talk.
          </p>
          <ButtonLink to="/services#contact" className="mt-8 w-full">
            Contact us
          </ButtonLink>
        </section>
      </div>
    </>
  );
}
