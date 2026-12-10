import { z } from 'zod';
import type { FailureReason } from '../failure-reasons';

export const ListIncidentsQuery = z
  .object({
    cursor: z.string().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
export type ListIncidentsQuery = z.infer<typeof ListIncidentsQuery>;

export type IncidentDto = {
  id: string;
  monitorId: string;
  monitorName: string;
  startedAt: string;
  confirmedAt: string;
  resolvedAt: string | null;
  cause: FailureReason;
  lastError: string | null;
  inMaintenance: boolean;
  acknowledgedAt: string | null;
};

export type IncidentSnapshotDto = {
  reason: FailureReason;
  message: string;
  statusCode: number | null;
  headers: Record<string, string>;
  bodyPreview: string | null;
  truncated: boolean;
  resolvedIp: string | null;
  finalUrl: string | null;
  timings: Record<string, number>;
  tls: { protocol: string | null; validTo: string; issuer: string } | null;
};

export type AlertDeliveryDto = {
  kind: 'down' | 'recovered' | 'reminder' | 'ssl_expiring' | 'slow' | 'domain_expiring';
  channel: { id: string; type: string; label: string };
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'skipped';
  attempts: number;
  sentAt: string | null;
  lastError: string | null;
  createdAt: string;
};

export type IncidentDetailDto = IncidentDto & {
  snapshot: IncidentSnapshotDto | null;
  deliveries: AlertDeliveryDto[];
};
