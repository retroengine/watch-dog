import { z } from 'zod';
import { isValidTimeZone } from './time-zones';

export const ROLES = ['user', 'admin'] as const;
export type Role = (typeof ROLES)[number];

// eslint-disable-next-line no-control-regex -- the point is to reject control characters
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/** A display name: shown in the UI, emails and alerts, so short and free of control characters. */
export const UserName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((name) => !CONTROL_CHARS.test(name), 'Names cannot contain control characters');

export const UpdateMeInput = z
  .object({
    name: UserName.optional(),
    timezone: z.string().refine(isValidTimeZone, 'Unknown time zone').optional(),
  })
  .strict();
export type UpdateMeInput = z.infer<typeof UpdateMeInput>;

export const DeleteMeInput = z.object({ confirm: z.literal('DELETE') }).strict();

export type MeDto = {
  id: string;
  email: string;
  name: string;
  role: Role;
  timezone: string;
  plan: {
    id: string;
    name: string;
    maxMonitors: number;
    minIntervalSeconds: number;
    maxStatusPages: number;
    channelTypes: string[];
  };
  usage: {
    monitors: { used: number; allowed: number };
    statusPages: { used: number; allowed: number };
  };
};

/** Matches Better Auth's minPasswordLength (apps/api/src/auth.ts), so the form says what the server will. */
export const Password = z.string().min(10, 'Use at least 10 characters').max(128, 'Use at most 128 characters');

export const SignUpForm = z.object({ name: UserName, email: z.email('Enter a valid email address'), password: Password });
export type SignUpForm = z.infer<typeof SignUpForm>;

export const SignInForm = z.object({
  email: z.email('Enter a valid email address'),
  password: z.string().min(1, 'Enter your password'),
});
export type SignInForm = z.infer<typeof SignInForm>;

export const ResetPasswordForm = z
  .object({ password: Password, confirm: z.string() })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'The passwords do not match' });
export type ResetPasswordForm = z.infer<typeof ResetPasswordForm>;
