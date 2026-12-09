import { Link } from 'react-router';
import type { Route } from './+types/bot';
import { PageIntro, Prose } from '~/components/marketing';
import { BOT_IPS, BOT_USER_AGENT, pageMeta } from '~/lib/site';

export function meta(): Route.MetaDescriptors {
  return pageMeta('/bot');
}

// Framework-required default export, pre-rendered (section M10 step 1). For site owners who found
// WatchdogBot in their logs: who it is, what it does, and how to make it stop.
export default function Bot() {
  return (
    <>
      <PageIntro eyebrow="WatchdogBot" title="The bot in your logs">
        WatchdogBot checks websites on behalf of Watchdog users who asked us to tell them when their site is down.
      </PageIntro>
      <Prose>
        <h2>How to recognise it</h2>
        <p>Every request carries this User-Agent:</p>
        <p>
          <code>{BOT_USER_AGENT}</code>
        </p>
        {BOT_IPS.length > 0 ? (
          <>
            <p>It connects only from these addresses:</p>
            <ul>
              {BOT_IPS.map((ip) => (
                <li key={ip}>
                  <code>{ip}</code>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>We will list the addresses it connects from here before the service launches.</p>
        )}

        <h2>What one check does</h2>
        <ul>
          <li>
            One request to one address the user entered, at the interval they chose: every 5 minutes at most on the free
            plan.
          </li>
          <li>
            If that request fails, it is retried after a short delay to confirm the failure before anyone is alerted.
          </li>
          <li>It follows redirects up to a limit, reads at most 1 MB of the response, and gives up after a timeout.</li>
          <li>
            It does not crawl links, run JavaScript or submit forms. A request may carry headers the user added, such as
            a key for their own API.
          </li>
          <li>All users together can check one host at most 30 times a minute; anything more waits.</li>
        </ul>

        <h2>How to make it stop</h2>
        <p>
          If WatchdogBot is checking a site you run and nobody asked you, <Link to="/services#contact">contact us</Link>{' '}
          with the domain and we will stop the checks. You can also block the User-Agent above. Monitoring a site
          without the owner's permission breaks our <Link to="/legal/acceptable-use">acceptable use policy</Link>.
        </p>
      </Prose>
    </>
  );
}
