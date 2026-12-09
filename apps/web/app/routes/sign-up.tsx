import { zodResolver } from '@hookform/resolvers/zod';
import { SignUpForm } from '@watchdog/shared';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router';
import { Button, LabeledInput, Notice } from '~/components/ui';
import { authClient } from '~/lib/auth-client';

export function meta() {
  return [{ title: 'Create your account · Watchdog' }];
}

// Framework-required default export.
export default function SignUp() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<SignUpForm>({ resolver: zodResolver(SignUpForm) });
  const { errors, isSubmitting } = formState;

  const onSubmit = handleSubmit(async (values) => {
    setError(null);
    const { error } = await authClient.signUp.email({ ...values, callbackURL: '/dashboard' });
    if (error) {
      setError(error.message ?? 'We could not create the account. Try again.');
      return;
    }
    void navigate(`/check-inbox?email=${encodeURIComponent(values.email)}`);
  });

  return (
    <>
      <h1 className="text-xl font-semibold">Create your account</h1>
      <p className="mt-1 text-sm text-muted">Free for up to 20 monitors. No card needed.</p>
      <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4">
        {error && <Notice tone="error">{error}</Notice>}
        <LabeledInput label="Name" autoComplete="name" error={errors.name?.message} {...register('name')} />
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
          autoComplete="new-password"
          hint="At least 10 characters."
          error={errors.password?.message}
          {...register('password')}
        />
        <Button type="submit" variant="primary" busy={isSubmitting} className="w-full">
          Create account
        </Button>
      </form>
      <p className="mt-6 text-center text-sm text-muted">
        Already have an account?{' '}
        <Link to="/sign-in" className="font-medium text-accent underline-offset-4 hover:underline">
          Sign in
        </Link>
      </p>
    </>
  );
}
