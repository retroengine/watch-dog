import { useSearchParams } from 'react-router';
import { Button, Notice } from '~/components/ui';
import { isApiError } from '~/lib/api';
import { useVerifyChannel } from '~/lib/queries';

export function meta() {
  return [{ title: 'Verify alert channel · Watchdog' }];
}

// Framework-required default export. No session needed: the signed token is the proof (section M7 step 7).
// Nothing happens on page load, because email scanners open every link; a person has to press the button.
export default function VerifyChannelLink() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const verify = useVerifyChannel();

  return (
    <>
      <h1 className="text-xl font-semibold">Verify this alert channel</h1>
      {verify.isSuccess ? (
        <div className="mt-4">
          <Notice tone="ok">
            <strong className="font-medium">{verify.data.label}</strong> is verified. Alerts will now reach it.
          </Notice>
        </div>
      ) : (
        <>
          <p className="mt-2 text-sm text-muted">
            Confirm that this address should receive Watchdog alerts. If you did not ask for this, close the page and
            nothing will be sent.
          </p>
          {verify.isError && (
            <div className="mt-4">
              <Notice tone="error">
                {isApiError(verify.error) && verify.error.status === 429
                  ? 'Too many tries. Wait a minute and try again.'
                  : 'This link is invalid or has expired. Open the channel in Watchdog to send a new one.'}
              </Notice>
            </div>
          )}
          <Button
            variant="primary"
            className="mt-6 w-full"
            busy={verify.isPending}
            disabled={!token}
            onClick={() => verify.mutate(token)}
          >
            Verify channel
          </Button>
        </>
      )}
    </>
  );
}
