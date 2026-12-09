import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link } from 'react-router';
import { z } from 'zod';
import { Button, LabeledInput, Notice } from '~/components/ui';
import { authClient } from '~/lib/auth-client';

const ForgotForm = z.object({ email: z.email('Enter a valid email address') });
type ForgotForm = z.infer<typeof ForgotForm>;

export function meta() {
  return [{ title: 'Reset your password · Watchdog' }];
}

// Framework-required default export.
export default function ForgotPassword() {
  const [sent, setSent] = useState(false);
  const { register, handleSubmit, formState } = useForm<ForgotForm>({ resolver: zodResolver(ForgotForm) });

  const onSubmit = handleSubmit(async ({ email }) => {
    await authClient.requestPasswordReset({ email, redirectTo: '/reset-password' });
    // Same answer whether or not the account exists, so the form can't be used to find accounts.
    setSent(true);
  });

  return (
    <>
      <h1 className="text-xl font-semibold">Reset your password</h1>
      {sent ? (
        <div className="mt-4 space-y-4">
          <Notice tone="ok">If an account uses that address, a reset link is on its way. It works for one hour.</Notice>
          <Link to="/sign-in" className="text-sm font-medium text-accent underline-offset-4 hover:underline">
            Back to sign in
          </Link>
        </div>
      ) : (
        <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4">
          <LabeledInput
            label="Email"
            type="email"
            autoComplete="email"
            error={formState.errors.email?.message}
            {...register('email')}
          />
          <Button type="submit" variant="primary" busy={formState.isSubmitting} className="w-full">
            Send reset link
          </Button>
        </form>
      )}
    </>
  );
}
