import { z } from 'zod';
import { isValidTimeZone } from './time-zones';

export const ROLES = ['user', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const UpdateMeInput = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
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
