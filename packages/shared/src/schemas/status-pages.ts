import { z } from 'zod';
import { isValidTimeZone } from '../time-zones';

// Control characters, and bidi overrides that would let public text display in a different order than it is.
// eslint-disable-next-line no-control-regex -- the point is to reject control characters
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const PublicText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !CONTROL_CHARS.test(s), 'Cannot contain control characters');

/** Same rule as the database CHECK (section 10.11): 3 to 40 lowercase letters, digits and inner dashes. */
export const STATUS_PAGE_SLUG = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;
/**
 * Addresses only an admin can claim: our own status page (the landing page shows it live) and words that
 * would let a user's page pose as Watchdog. Slugs are public and first come, first served otherwise.
 */
export const RESERVED_STATUS_SLUGS: ReadonlySet<string> = new Set([
  'watchdog',
  'watchdogbot',
  'status',
  'official',
  'admin',
  'api',
  'app',
  'www',
  'help',
  'support',
  'security',
  'abuse',
  'billing',
  'login',
  'signin',
  'signup',
  'system',
  'team',
  'staff',
]);

export const StatusPageSlug = z
  .string()
  .trim()
  .regex(STATUS_PAGE_SLUG, 'Use 3 to 40 lowercase letters, digits and dashes, not starting or ending with a dash');

/** Components on one page. Plenty for a real status page; a bound on the public page's work. */
export const MAX_STATUS_PAGE_COMPONENTS = 50;

export const StatusPageComponentInput = z.object({ monitorId: z.uuid(), displayName: PublicText(80) }).strict();

const StatusPageFields = z.object({
  slug: StatusPageSlug,
  title: PublicText(80),
  description: z
    .string()
    .trim()
    .max(500)
    .refine((t) => !t.includes('\u0000'), 'Cannot contain a NUL character')
    .nullable()
    .transform((s) => (s === '' ? null : s)),
  timezone: z.string().refine(isValidTimeZone, 'Unknown time zone'),
  published: z.boolean(),
  /** In display order; `position` is the index. */
  components: z
    .array(StatusPageComponentInput)
    .max(MAX_STATUS_PAGE_COMPONENTS)
    .refine((list) => new Set(list.map((c) => c.monitorId)).size === list.length, 'A monitor can appear only once'),
});

export const CreateStatusPage = StatusPageFields.extend({
  description: StatusPageFields.shape.description.default(null),
  timezone: StatusPageFields.shape.timezone.default('UTC'),
  published: z.boolean().default(false),
  components: StatusPageFields.shape.components.default([]),
}).strict();
export type CreateStatusPageInput = z.infer<typeof CreateStatusPage>;

/** Every field optional; `components`, when given, replaces the whole list. */
export const UpdateStatusPage = StatusPageFields.partial().strict();
export type UpdateStatusPageInput = z.infer<typeof UpdateStatusPage>;

export type StatusPageDto = {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  timezone: string;
  published: boolean;
  components: { monitorId: string; displayName: string; position: number }[];
  createdAt: string;
};

// --- The public side (section M10 step 5). Its own types: never reuse owner DTOs for public output. ---

export const COMPONENT_STATUSES = ['operational', 'degraded', 'down', 'maintenance', 'unknown'] as const;
export type ComponentStatus = (typeof COMPONENT_STATUSES)[number];

export const OVERALL_STATUSES = ['operational', 'degraded', 'partial_outage', 'major_outage', 'maintenance'] as const;
export type OverallStatus = (typeof OVERALL_STATUSES)[number];

/** Days of bars on a public page. */
export const PUBLIC_STATUS_DAYS = 90;

/**
 * Everything a status page shows, and nothing else: display names the owner typed, statuses, uptime and
 * times. No URLs, error messages, snapshots, reasons or internal IDs.
 */
export type PublicStatusDto = {
  title: string;
  description: string | null;
  timezone: string;
  overall: OverallStatus;
  components: {
    name: string;
    status: ComponentStatus;
    uptime90d: number | null;
    days: { date: string; uptime: number | null }[];
  }[];
  incidents: { component: string; startedAt: string; resolvedAt: string | null }[];
  maintenance: { components: string[]; startsAt: string; endsAt: string }[];
  updatedAt: string;
};
