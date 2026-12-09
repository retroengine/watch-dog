import type { Route } from './+types/home';
import { Logo } from '~/components/logo';
import { ButtonLink } from '~/components/ui';

export function meta(): Route.MetaDescriptors {
  return [{ title: 'Watchdog' }, { name: 'description', content: 'Website and API monitoring.' }];
}

// Framework-required default export. The real marketing site arrives in M10.
export default function Home() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-3xl flex-col justify-center gap-8 px-6 py-16">
      <Logo />
      <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
        Know your site is down before your customers do.
      </h1>
      <p className="max-w-xl text-lg text-muted">
        Watchdog checks your websites and APIs around the clock, measures every phase of each request, and tells
        you on email, Telegram, Discord or Slack the moment something breaks.
      </p>
      <div className="flex flex-wrap gap-3">
        <ButtonLink to="/sign-up" variant="primary">
          Start monitoring free
        </ButtonLink>
        <ButtonLink to="/sign-in">Sign in</ButtonLink>
      </div>
    </main>
  );
}
