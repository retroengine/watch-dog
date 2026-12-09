import { zodResolver } from '@hookform/resolvers/zod';
import { ResetPasswordForm } from '@watchdog/shared';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Button, LabeledInput, Notice } from '~/components/ui';
import { authClient } from '~/lib/auth-client';

export function meta() {
  return [{ title: 'Choose a new password · Watchdog' }];
}

// Framework-required default export. Better Auth redirects here with ?token=… (or ?error=INVALID_TOKEN).
export default function ResetPassword() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get('token');
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<ResetPasswordForm>({
    resolver: zodResolver(ResetPasswordForm),
  });

  if (!token || params.get('error')) {
    return (
      <>
        <h1 className="text-xl font-semibold">This link has expired</h1>
        <p className="mt-2 text-sm text-muted">Reset links work once, for one hour. Ask for a new one.</p>
        <Link
          to="/forgot-password"
          className="mt-4 inline-block text-sm font-medium text-accent underline-offset-4 hover:underline"
        >
          Send a new link
        </Link>
      </>
    );
  }

  const onSubmit = handleSubmit(async ({ password }) => {
    setError(null);
    const { error } = await authClient.resetPassword({ newPassword: password, token });
    if (error) {
      setError(error.message ?? 'We could not change the password. Ask for a new link.');
      return;
    }
    void navigate('/sign-in?reset=done', { replace: true });
  });

  return (
    <>
      <h1 className="text-xl font-semibold">Choose a new password</h1>
      <p className="mt-1 text-sm text-muted">This signs you out everywhere else.</p>
      <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4">
        {error && <Notice tone="error">{error}</Notice>}
        <LabeledInput
          label="New password"
          type="password"
          autoComplete="new-password"
          hint="At least 10 characters."
          error={formState.errors.password?.message}
          {...register('password')}
        />
        <LabeledInput
          label="Repeat it"
          type="password"
          autoComplete="new-password"
          error={formState.errors.confirm?.message}
          {...register('confirm')}
        />
        <Button type="submit" variant="primary" busy={formState.isSubmitting} className="w-full">
          Change password
        </Button>
      </form>
    </>
  );
}
