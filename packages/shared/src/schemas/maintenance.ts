import { z } from 'zod';

/** Longest window (section M10 step 3): long enough for a migration weekend, short enough to not hide a month. */
export const MAINTENANCE_MAX_MS = 7 * 24 * 3600_000;
/** Clock skew allowed when a window "starts now": the browser's clock may be a little behind the server's. */
export const MAINTENANCE_START_SKEW_MS = 5 * 60_000;

const Instant = z.iso.datetime({ offset: true, message: 'Use an ISO 8601 date and time' });
const Reason = z
  .string()
  .trim()
  .max(200)
  .refine((t) => !t.includes('\u0000'), 'Cannot contain a NUL character')
  .nullable();

/** Why a start and end don't make a window, or null if they do. Shared by the form, the API and PATCH merges. */
export function windowProblem(startsAt: Date, endsAt: Date): string | null {
  if (endsAt.getTime() <= startsAt.getTime()) return 'A window must end after it starts';
  if (endsAt.getTime() - startsAt.getTime() > MAINTENANCE_MAX_MS) return 'A window can last at most 7 days';
  return null;
}

export const CreateMaintenanceWindow = z
  .object({
    monitorId: z.uuid().nullable(), // null = all of your monitors
    startsAt: Instant,
    endsAt: Instant,
    reason: Reason.default(null),
  })
  .strict()
  .superRefine((w, ctx) => {
    const problem = windowProblem(new Date(w.startsAt), new Date(w.endsAt));
    if (problem) ctx.addIssue({ code: 'custom', path: ['endsAt'], message: problem });
  });
export type CreateMaintenanceWindowInput = z.infer<typeof CreateMaintenanceWindow>;

/** Monitor scope can't change: delete and recreate instead, so a window's history stays what it was. */
export const UpdateMaintenanceWindow = z
  .object({ startsAt: Instant, endsAt: Instant, reason: Reason })
  .partial()
  .strict();
export type UpdateMaintenanceWindowInput = z.infer<typeof UpdateMaintenanceWindow>;

export const MAINTENANCE_STATES = ['upcoming', 'active', 'ended'] as const;
export type MaintenanceState = (typeof MAINTENANCE_STATES)[number];

export type MaintenanceWindowDto = {
  id: string;
  monitorId: string | null;
  monitorName: string | null;
  startsAt: string;
  endsAt: string;
  reason: string | null;
  state: MaintenanceState;
  createdAt: string;
};
