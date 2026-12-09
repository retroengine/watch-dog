import { Link } from 'react-router';
import type { Route } from './+types/legal-privacy';
import { PageIntro, Prose } from '~/components/marketing';
import { LEGAL_UPDATED, pageMeta } from '~/lib/site';

export function meta(): Route.MetaDescriptors {
  return pageMeta('/legal/privacy');
}

// Retention as built (section 10.14). Keep this table in step with the retention jobs.
const RETENTION = [
  ['Raw check results', '30 days'],
  ['Hourly summaries', '90 days'],
  ['Daily summaries', '365 days on the free plan'],
  ['Incidents', 'While the monitor exists; response snapshots are cleared after 30 days'],
  ['Alert history and delivery records', '90 days'],
  ['"Test now" results', '24 hours'],
  ['Security audit log', '1 year'],
];

// Framework-required default export, pre-rendered. A plain-language draft: have it reviewed before launch,
// including current requirements under India's Digital Personal Data Protection Act (section M10 step 1).
export default function Privacy() {
  return (
    <>
      <PageIntro title="Privacy policy">Last updated {LEGAL_UPDATED}.</PageIntro>
      <Prose>
        <p>This policy explains what Watchdog stores about you, why, for how long, and how to delete it.</p>
        <h2>What we store</h2>
        <ul>
          <li>
            <strong>Your account:</strong> name, email address, a hash of your password (never the password itself),
            your time zone, and the sessions you are signed in with.
          </li>
          <li>
            <strong>Your monitors:</strong> the addresses and settings you enter. Secret headers are encrypted and never
            shown again after you save them.
          </li>
          <li>
            <strong>Check results:</strong> status codes, timings and, during an outage, a short snapshot of the
            response to help you find the cause.
          </li>
          <li>
            <strong>Alert channels:</strong> the email addresses, chat IDs and webhook addresses alerts go to,
            encrypted.
          </li>
          <li>
            <strong>Contact form:</strong> your name, email, message and IP address, so we can reply and keep out spam.
          </li>
        </ul>
        <p>
          We use only the cookies needed to keep you signed in and remember your theme. There is no advertising or
          third-party tracking.
        </p>
        <h2>Why</h2>
        <p>
          To run the service you signed up for: checking your sites, alerting you, showing your history, and keeping the
          service secure and free of abuse. We do not sell your data.
        </p>
        <h2>How long we keep it</h2>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left">
              <th className="py-2 pr-4 font-medium">Data</th>
              <th className="py-2 font-medium">Kept for</th>
            </tr>
          </thead>
          <tbody>
            {RETENTION.map(([what, how]) => (
              <tr key={what} className="border-b border-border">
                <td className="py-2 pr-4">{what}</td>
                <td className="py-2 text-muted">{how}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <h2>Deleting your data</h2>
        <p>
          Delete your account from Settings and your account, monitors, incidents, channels and status pages are removed
          at once. Raw check results already written age out within 30 days. To have a contact form message deleted,{' '}
          <Link to="/services#contact">ask us</Link>.
        </p>
        <h2>Who processes it</h2>
        <p>
          Your data is stored in our own PostgreSQL database. Alert emails go through an email delivery provider, and
          Telegram, Discord and Slack alerts go through those services when you choose them.
        </p>
      </Prose>
    </>
  );
}
