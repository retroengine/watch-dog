import { z } from 'zod';

/** README badges (section M10 step 6): the monitor's status, or its uptime over 30 days. */
export const BADGE_KINDS = ['status', 'uptime30d'] as const;
export type BadgeKind = (typeof BADGE_KINDS)[number];
export const BadgeQuery = z.object({ kind: z.enum(BADGE_KINDS).default('status') });

/** `publicId` is random and separate from the monitor's UUID; null means the badge is off. */
export type BadgeDto = { publicId: string | null };
