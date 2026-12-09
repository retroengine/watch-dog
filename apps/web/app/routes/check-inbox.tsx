import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Button, Notice } from '~/components/ui';
import { authClient } from '~/lib/auth-client';

export function meta() {
  return [{ title: 'Check your inbox · Watchdog' }];
}

// Framework-required default export: shown after sign-up, and from sign-in for unverified accounts.
export default function CheckInbox() {
  const [params] = useSearchParams();
  const email = params.get('email') ?? '';
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');

  async function resend() {
    setState('sending');
    const { error } = await authClient.sendVerificationEmail({ email, callbackURL: '/dashboard' });
    setState(error ? 'error' : 'sent');
  }

  return (
    <>
      <h1 className="text-xl font-semibold">Check your inbox</h1>
      <p className="mt-2 text-sm text-muted">
        We sent a verification link to{' '}
        {email ? <strong className="font-medium text-text">{email}</strong> : 'your email address'}. Open it to
        finish creating your account. The link works for one hour.
      </p>
      <div className="mt-6 space-y-3">
        {state === 'sent' && <Notice tone="ok">Sent. It can take a minute to arrive; check spam too.</Notice>}
        {state === 'error' && <Notice tone="error">We could not send it just now. Wait a minute and try again.</Notice>}
        {email && (
          <Button onClick={() => void resend()} busy={state === 'sending'} disabled={state === 'sent'}>
            Send the link again
          </Button>
        )}
      </div>
      <p className="mt-6 text-sm text-muted">
        Already verified?{' '}
        <Link to="/sign-in" className="font-medium text-accent underline-offset-4 hover:underline">
          Sign in
        </Link>
      </p>
    </>
  );
}
