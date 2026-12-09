import type { Route } from './+types/services';
import { ContactForm } from '~/components/contact-form';
import { Feature, PageIntro } from '~/components/marketing';
import { pageMeta } from '~/lib/site';

export function meta(): Route.MetaDescriptors {
  return pageMeta('/services');
}

// Framework-required default export, pre-rendered (section M10 step 1). The form works after hydration.
export default function Services() {
  return (
    <>
      <PageIntro eyebrow="Web development" title="We build it, then we watch over it">
        We design and build websites and web apps for businesses, and keep them healthy after launch with the same
        monitoring you see on this site.
      </PageIntro>
      <div className="mx-auto max-w-6xl space-y-16 px-4 pb-20 sm:px-6">
        <section aria-labelledby="offer-heading">
          <h2 id="offer-heading" className="text-xl font-semibold">
            What we do
          </h2>
          <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Feature title="Websites">
              Fast, accessible business sites that work well on phones, with content you can edit yourself.
            </Feature>
            <Feature title="Web apps">
              Dashboards, booking systems and internal tools, built with React, Node.js and PostgreSQL.
            </Feature>
            <Feature title="Care after launch">
              Monitoring from day one, alerts to us and to you, and fixes when something breaks.
            </Feature>
          </div>
        </section>

        <section aria-labelledby="how-heading">
          <h2 id="how-heading" className="text-xl font-semibold">
            How a project goes
          </h2>
          <ol className="mt-5 grid gap-4 text-sm sm:grid-cols-4">
            {[
              ['Talk', 'You tell us what you need; we ask questions and send a written proposal.'],
              ['Build', 'Short cycles with something you can click every week.'],
              ['Launch', 'We move it live, set up monitoring and hand over the keys.'],
              ['Watch', 'Watchdog checks it around the clock; we hear about problems before your customers do.'],
            ].map(([title, text], i) => (
              <li key={title} className="rounded-xl border border-border bg-surface p-4">
                <p className="num text-xs text-muted">Step {i + 1}</p>
                <p className="mt-1 font-medium">{title}</p>
                <p className="mt-1 text-muted">{text}</p>
              </li>
            ))}
          </ol>
        </section>

        <section id="contact" aria-labelledby="contact-heading" className="grid gap-8 lg:grid-cols-[1fr_1.4fr]">
          <div className="space-y-3">
            <h2 id="contact-heading" className="text-xl font-semibold">
              Tell us about your project
            </h2>
            <p className="text-muted">A few lines about what you need and when. We reply by email.</p>
          </div>
          <div className="relative rounded-2xl border border-border bg-surface p-6">
            <ContactForm />
          </div>
        </section>
      </div>
    </>
  );
}
