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
