import { Link } from 'react-router';
import type { Route } from './+types/legal-acceptable-use';
import { PageIntro, Prose } from '~/components/marketing';
import { LEGAL_UPDATED, pageMeta } from '~/lib/site';

export function meta(): Route.MetaDescriptors {
  return pageMeta('/legal/acceptable-use');
}

// Framework-required default export, pre-rendered. A plain-language draft: have it reviewed before launch.
export default function AcceptableUse() {
  return (
    <>
      <PageIntro title="Acceptable use">Last updated {LEGAL_UPDATED}.</PageIntro>
      <Prose>
        <p>Watchdog sends requests to other people's servers on your behalf, so a few rules keep that fair.</p>
        <h2>Only monitor what you are authorised to monitor</h2>
        <p>
          Add a monitor only for a site or API you own, run, or have the owner's permission to check. If a site owner
          asks us to stop checking their site, we will.
        </p>
        <h2>Not allowed</h2>
        <ul>
          <li>Using Watchdog to load-test, flood or attack any server, or to get around another site's rate limits.</li>
          <li>Pointing monitors at private networks, internal addresses or Watchdog itself; we block these anyway.</li>
          <li>Using status pages, badges or alerts to spread spam, malware or content that is illegal.</li>
          <li>Creating many accounts to get past plan limits, or sharing access to get around them.</li>
          <li>Probing or attacking Watchdog, or other users' data.</li>
        </ul>
        <h2>What happens if the rules are broken</h2>
        <p>
          We may pause monitors, suspend the account, and tell the affected site owner. To report abuse,{' '}
          <Link to="/services#contact">contact us</Link>; for questions about our bot, see the{' '}
          <Link to="/bot">WatchdogBot page</Link>.
        </p>
      </Prose>
    </>
  );
}
