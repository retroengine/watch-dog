import { zodResolver } from '@hookform/resolvers/zod';
import { CreateFeedbackInput, FEEDBACK_KINDS } from '@watchdog/shared';
import { useForm } from 'react-hook-form';
import { useSearchParams } from 'react-router';
import type { z } from 'zod';
import { Button, Card, Field, inputClass, Notice, PageHeader } from '~/components/ui';
import { isApiError } from '~/lib/api';
import { useSendFeedback } from '~/lib/queries';

export function meta() {
  return [{ title: 'Send feedback · Watchdog' }];
}

const KIND_LABEL: Record<(typeof FEEDBACK_KINDS)[number], string> = {
  bug: 'Something is broken',
  idea: 'An idea',
  other: 'Something else',
};

type FormIn = z.input<typeof CreateFeedbackInput>;
type FormOut = z.output<typeof CreateFeedbackInput>;

// Framework-required default export (section M11: in-app feedback).
export default function Feedback() {
  const [params] = useSearchParams();
  // Only an in-app path is kept (the schema's rule); anything else is dropped rather than blocking the form.
  const fromParam = CreateFeedbackInput.shape.page.safeParse(params.get('from'));
  const from = fromParam.success ? fromParam.data : null;
  const send = useSendFeedback();
  const { register, handleSubmit, formState, reset } = useForm<FormIn, unknown, FormOut>({
    resolver: zodResolver(CreateFeedbackInput),
    defaultValues: { kind: 'bug', message: '', page: from },
  });
  const { errors } = formState;
  const onSubmit = handleSubmit((values) =>
    send.mutate(values, { onSuccess: () => reset({ kind: 'bug', message: '', page: from }) }),
  );

  return (
    <>
      <PageHeader title="Send feedback">
        <p className="max-w-2xl text-sm text-muted">
          Tell us what broke or what would help. Admins read every message.
        </p>
      </PageHeader>
      <Card className="max-w-2xl">
        <form onSubmit={onSubmit} noValidate className="space-y-4">
          {send.isSuccess && <Notice tone="ok">Thanks, we got it.</Notice>}
          {send.isError && (
            <Notice tone="error">
              {isApiError(send.error, 'RATE_LIMITED')
                ? send.error.message
                : 'Your feedback did not go through. Please try again.'}
            </Notice>
          )}
          <Field label="What kind of feedback?">
            {(id) => (
              <select id={id} className={inputClass} {...register('kind')}>
                {FEEDBACK_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Message" error={errors.message?.message}>
            {(id, describedBy) => (
              <textarea
                id={id}
                rows={6}
                aria-describedby={describedBy}
                aria-invalid={errors.message ? true : undefined}
                className={inputClass}
                {...register('message')}
              />
            )}
          </Field>
          {from && <p className="text-xs text-muted">Sent from {from}</p>}
          <Button type="submit" variant="primary" busy={send.isPending}>
            Send feedback
          </Button>
        </form>
      </Card>
    </>
  );
}
