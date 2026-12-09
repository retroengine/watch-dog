import { zodResolver } from '@hookform/resolvers/zod';
import { useQueryClient } from '@tanstack/react-query';
import { SignInForm } from '@watchdog/shared';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Button, LabeledInput, Notice } from '~/components/ui';
import { authClient } from '~/lib/auth-client';
import { safeNext } from '~/lib/safe-next';

export function meta() {
  return [{ title: 'Sign in · Watchdog' }];
}

// Framework-required default export.
export default function SignIn() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params] = useSearchParams();
  const [error, setError] = useState<{ message: string; unverified: boolean } | null>(null);
  const { register, handleSubmit, formState, getValues } = useForm<SignInForm>({ resolver: zodResolver(SignInForm) });
  const { errors, isSubmitting } = formState;

  const onSubmit = handleSubmit(async (values) => {
    setError(null);
    const { error } = await authClient.signIn.email(values);
    if (error) {
      const unverified = error.status === 403;
      setError({
        unverified,
        message: unverified
          ? 'Please verify your email first. We sent you a link when you signed up.'
          : (error.message ?? 'We could not sign you in. Try again.'),
      });
      return;
    }
    // A previous user's data must never show for a moment.
    queryClient.clear();
    void navigate(safeNext(params.get('next')), { replace: true });
  });

  return (
    <>
      <h1 className="text-xl font-semibold">Sign in</h1>
      <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4">
        {params.get('reset') === 'done' && <Notice tone="ok">Your password was changed. Sign in with the new one.</Notice>}
        {error && (
          <Notice tone="error">
            {error.message}{' '}
            {error.unverified && (
              <Link
                className="font-medium underline underline-offset-2"
                to={`/check-inbox?email=${encodeURIComponent(getValues('email'))}`}
              >
                Send it again
              </Link>
            )}
          </Notice>
        )}
        <LabeledInput
          label="Email"
          type="email"
          autoComplete="email"
          error={errors.email?.message}
          {...register('email')}
        />
        <LabeledInput
          label="Password"
          type="password"
          autoComplete="current-password"
          error={errors.password?.message}
          {...register('password')}
        />
        <div className="flex justify-end">
          <Link to="/forgot-password" className="text-sm text-accent underline-offset-4 hover:underline">
            Forgot your password?
          </Link>
        </div>
        <Button type="submit" variant="primary" busy={isSubmitting} className="w-full">
          Sign in
        </Button>
      </form>
      <p className="mt-6 text-center text-sm text-muted">
        New to Watchdog?{' '}
        <Link to="/sign-up" className="font-medium text-accent underline-offset-4 hover:underline">
          Create an account
        </Link>
      </p>
    </>
  );
}
