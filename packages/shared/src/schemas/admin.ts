import { z } from 'zod';
import type { Role } from '../me';

/** Why a monitor isn't being checked although its owner didn't pause it (section M11 step 1). */
export const SUSPENDED_REASONS = ['target_blocked', 'account_disabled', 'over_quota'] as const;
export type SuspendedReason = (typeof SUSPENDED_REASONS)[number];

export const SUSPENDED_REASON_TEXT: Record<SuspendedReason, string> = {
  target_blocked: "Suspended: this site's host can't be monitored on Watchdog.",
  account_disabled: 'Suspended: the account is disabled.',
  over_quota: 'Suspended: your plan allows fewer monitors. Delete one or change plan to resume it.',
};

/** The guarantees the doctor checks every 10 minutes (section M11 step 4). */
export const DOCTOR_CHECKS = [
  'down_without_incident',
  'incident_on_healthy_monitor',
  'current_incident_mismatch',
  'down_alert_missing',
  'stuck_deliveries',
  'overdue_monitors',
  'future_partitions',
  'rollup_watermark_stale',
] as const;
export type DoctorCheck = (typeof DOCTOR_CHECKS)[number];

const Text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((t) => !t.includes('\u0000'), 'Cannot contain a NUL character');

/** A host to block, or a pasted URL; core normalises it to the form monitors store (`target_host`). */
export const BlockedHostName = z.string().trim().min(1).max(300);

export const AdminUsersQuery = z.object({ q: z.string().trim().max(200).default('') });
export const DisableUserInput = z.object({ reason: Text(500) }).strict();
export const ChangePlanInput = z.object({ planId: z.string().min(1).max(50) }).strict();
export const BlockHostInput = z.object({ host: BlockedHostName, reason: Text(500) }).strict();
export type BlockHostInput = z.input<typeof BlockHostInput>;
export const AuditQuery = z.object({
  actorId: z.string().max(100).optional(),
  targetId: z.string().max(200).optional(),
  /** Entries with a smaller id than this: the next page. */
  before: z.coerce.number().int().positive().optional(),
});

export type AdminUserRow = {
  id: string;
  email: string;
  name: string;
  role: Role;
  planId: string;
  createdAt: string;
  disabledAt: string | null;
  disabledReason: string | null;
  monitors: number;
};

export type AdminUserDetail = AdminUserRow & {
  emailVerified: boolean;
  activeMonitors: number;
  suspended: Record<SuspendedReason, number>;
  channels: number;
  statusPages: number;
  /** Scheduled checks per minute across their active monitors. */
  checksPerMinute: number;
  sessions: number;
};

export type PlanDto = {
  id: string;
  name: string;
  maxMonitors: number;
  maxStatusPages: number;
  minIntervalSeconds: number;
};

export type BlockedHostDto = {
  host: string;
  reason: string;
  createdBy: string | null;
  createdAt: string;
  /** Monitors suspended because of this block right now. */
  suspendedMonitors: number;
};

export type TopTargetDto = {
  host: string;
  monitors: number;
  accounts: number;
  checksPerMinute: number;
};

export type DoctorReport = {
  ranAt: string;
  /** Rows breaking each guarantee: 0 means it holds. */
  failures: Record<DoctorCheck, number>;
  /** Up to five example ids per failing check, to start the investigation. */
  samples: Partial<Record<DoctorCheck, string[]>>;
};

export type SystemHealthDto = {
  doctor: DoctorReport | null;
  jobs: { name: string; value: unknown; updatedAt: string }[];
  outboxPending: number;
  users: number;
  disabledUsers: number;
  activeMonitors: number;
  suspendedMonitors: number;
};

export type AuditEntryDto = {
  id: number;
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  targetType: string;
  targetId: string;
  details: unknown;
  createdAt: string;
};
