import { zodResolver } from '@hookform/resolvers/zod';
import { ContactMessage, type ContactMessageInput } from '@watchdog/shared';
import { useForm } from 'react-hook-form';
import { isApiError } from '~/lib/api';
import { useSendContactMessage } from '~/lib/queries';
import { Button, Field, inputClass, LabeledInput, Notice } from './ui';

/**
 * The services contact form (section M10 step 2). No account needed. `website` is the honeypot: moved off
 * screen and hidden from screen readers and the tab order, so only a bot fills it in. The API drops those.
 */
export function ContactForm() {
  const send = useSendContactMessage();
  const { register, handleSubmit, formState, reset } = useForm<ContactMessageInput, unknown, ContactMessage>({
    resolver: zodResolver(ContactMessage),
    defaultValues: { name: '', email: '', message: '', website: '' },
  });
  const { errors } = formState;

  const onSubmit = handleSubmit((values) =>
    send.mutate(values, { onSuccess: () => reset({ name: '', email: '', message: '', website: '' }) }),
  );

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4">
      {send.isSuccess && <Notice tone="ok">Thanks, we have your message and will reply by email.</Notice>}
      {send.isError && (
        <Notice tone="error">
          {isApiError(send.error, 'RATE_LIMITED')
            ? 'You have sent several messages already. Please try again in an hour.'
            : 'Your message did not go through. Please try again.'}
        </Notice>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <LabeledInput label="Name" autoComplete="name" error={errors.name?.message} {...register('name')} />
        <LabeledInput
          label="Email"
          type="email"
          autoComplete="email"
          error={errors.email?.message}
          {...register('email')}
        />
      </div>
      <Field label="What do you need?" error={errors.message?.message} hint="A few lines is plenty.">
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
      <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
        <label>
          Website
          <input type="text" tabIndex={-1} autoComplete="off" {...register('website')} />
        </label>
      </div>
      <Button type="submit" variant="primary" busy={send.isPending}>
        Send message
      </Button>
    </form>
  );
}
