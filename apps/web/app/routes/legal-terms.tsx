import { Link } from 'react-router';
import type { Route } from './+types/legal-terms';
import { PageIntro, Prose } from '~/components/marketing';
import { LEGAL_UPDATED, pageMeta } from '~/lib/site';

export function meta(): Route.MetaDescriptors {
  return pageMeta('/legal/terms');
}

// Framework-required default export, pre-rendered. A plain-language draft: have it reviewed before launch
// (section M10 step 1).
export default function Terms() {
  return (
    <>
      <PageIntro title="Terms of service">Last updated {LEGAL_UPDATED}.</PageIntro>
      <Prose>
        <p>
          These terms apply when you use Watchdog, the website and API monitoring service on this site. By creating an
          account you agree to them.
        </p>
        <h2>Your account</h2>
        <ul>
          <li>You need a valid email address, and you are responsible for what happens under your account.</li>
          <li>Keep your password to yourself. Tell us at once if you think someone else has used your account.</li>
          <li>You can delete your account at any time from Settings.</li>
        </ul>
        <h2>Using Watchdog</h2>
        <ul>
          <li>
            Only monitor addresses you own or are authorised to monitor, and follow the{' '}
            <Link to="/legal/acceptable-use">acceptable use policy</Link>.
          </li>
          <li>
            Plan limits apply: the number of monitors, how often they are checked, and how many status pages you have.
          </li>
          <li>
            We may suspend monitors or accounts that break these terms or harm others, and we will tell you why when we
            can.
          </li>
        </ul>
        <h2>What we promise, and what we don't</h2>
        <ul>
          <li>We work to check your monitors on time and to deliver every alert, and we tell you how we measure.</li>
          <li>
            Monitoring can miss things: checks run from one location, and email and chat providers can delay messages.
            Watchdog is provided as is, without a guarantee that it will catch every outage.
          </li>
          <li>
            The free plan is free; we may change plans and limits, and we will give notice before a change affects you.
          </li>
        </ul>
        <h2>Changes and contact</h2>
        <p>
          If these terms change, we will update the date above and tell account holders about important changes by
          email. Questions? <Link to="/services#contact">Contact us</Link>.
        </p>
      </Prose>
    </>
  );
}
