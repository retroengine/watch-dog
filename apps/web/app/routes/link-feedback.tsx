import { useSearchParams } from 'react-router';
import { Button, Loading, Notice } from '~/components/ui';
import { useAlertFeedbackInfo, useSendAlertFeedback } from '~/lib/queries';

export function meta() {
  return [{ title: 'Alert feedback · Watchdog' }];
}

const KIND_TEXT: Record<string, string> = {
  down: 'the down alert',
  recovered: 'the recovery alert',
  reminder: 'the reminder',
  ssl_expiring: 'the certificate warning',
  slow: 'the slow-response alert',
  domain_expiring: 'the domain warning',
};

// Framework-required default export. "Was this alert useful?" from a link in the alert; the answer needs a
// button press, not just opening the link (scanners open links).
export default function FeedbackLink() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const info = useAlertFeedbackInfo(token);
  const send = useSendAlertFeedback();

  if (!token || info.isError) {
    return (
      <>
        <h1 className="text-xl font-semibold">Alert feedback</h1>
        <div className="mt-4">
          <Notice tone="error">This link is invalid or has expired.</Notice>
        </div>
      </>
    );
  }
  if (info.isPending) return <Loading rows={2} />;

  const answered = send.isSuccess ? send.variables.useful : info.data.useful;
  return (
    <>
      <h1 className="text-xl font-semibold">Was this alert useful?</h1>
      <p className="mt-2 text-sm text-muted">
        About {KIND_TEXT[info.data.kind] ?? 'the alert'} for{' '}
        <strong className="text-text">{info.data.monitorName}</strong>. Your answer helps us tune what we send.
      </p>
      {answered !== null && (
        <div className="mt-4">
          <Notice tone="ok">Thanks. You answered “{answered ? 'yes' : 'no'}”; you can change it below.</Notice>
        </div>
      )}
      {send.isError && (
        <div className="mt-4">
          <Notice tone="error">We could not save that. Try again in a minute.</Notice>
        </div>
      )}
      <div className="mt-6 grid grid-cols-2 gap-3">
        <Button
          variant={answered === true ? 'primary' : 'secondary'}
          aria-pressed={answered === true}
          busy={send.isPending && send.variables.useful}
          onClick={() => send.mutate({ token, useful: true })}
        >
          Yes, useful
        </Button>
        <Button
          variant={answered === false ? 'primary' : 'secondary'}
          aria-pressed={answered === false}
          busy={send.isPending && !send.variables.useful}
          onClick={() => send.mutate({ token, useful: false })}
        >
          No, noise
        </Button>
      </div>
    </>
  );
}
