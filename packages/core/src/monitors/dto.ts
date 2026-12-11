import {
  Certificate,
  HttpConfig,
  LastCheck,
  worstCaseDetectSeconds,
  type MonitorDto,
  type MonitorStatus,
  type SuspendedReason,
} from '@watchdog/shared';
import { maskHeaders, parseStoredSecrets } from '../crypto';
import { scheduleOf } from '../heartbeats/schedule';
import type { z } from 'zod';
import type { MonitorRow } from './types';

/** The only function that decides what of a monitor leaves the server. Secret values never do. */
export function toMonitorDto(row: MonitorRow, channelIds: string[] = []): MonitorDto {
  const base = {
    id: row.id,
    name: row.name,
    intervalSeconds: row.interval_seconds,
    timeoutMs: row.timeout_ms,
    failureThreshold: row.failure_threshold,
    recoveryThreshold: row.recovery_threshold,
    retryDelaySeconds: row.retry_delay_seconds,
    reminderMinutes: row.reminder_minutes,
    slowThresholdMs: row.slow_threshold_ms,
    slowAlerts: row.slow_alerts,
    apdexTMs: row.apdex_t_ms,
    worstCaseDetectSeconds:
      row.type === 'heartbeat'
        ? row.interval_seconds + (row.heartbeat_grace_seconds ?? 0)
        : worstCaseDetectSeconds({
            intervalSeconds: row.interval_seconds,
            failureThreshold: row.failure_threshold,
            retryDelaySeconds: row.retry_delay_seconds,
            timeoutMs: row.timeout_ms,
          }),
    status: row.status as MonitorStatus,
    isPaused: row.is_paused,
    suspendedReason: row.suspended_reason as SuspendedReason | null,
    degraded: row.degraded,
    lastCheckedAt: row.last_checked_at?.toISOString() ?? null,
    lastCheck: parsedOrNull(LastCheck, row.last_check_summary),
    nextCheckAt: row.next_check_at.toISOString(),
    channelIds,
    publicId: row.public_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
  if (row.type === 'tcp') return { ...base, type: 'tcp', host: row.target_host ?? '', port: tcpPortOf(row) };
  if (row.type === 'heartbeat') {
    return {
      ...base,
      type: 'heartbeat',
      heartbeat: {
        token: row.heartbeat_token ?? '',
        schedule: scheduleOf(row),
        graceSeconds: row.heartbeat_grace_seconds ?? 0,
        lastPingAt: row.last_ping_at?.toISOString() ?? null,
        lastStartAt: row.last_start_at?.toISOString() ?? null,
      },
    };
  }
  return {
    ...base,
    type: 'http',
    url: row.url ?? '',
    sslWarnDays: row.ssl_warn_days,
    certificate: parsedOrNull(Certificate, row.ssl_info),
    config: storedConfig(row.config),
    secretHeaders: maskHeaders(parseStoredSecrets(row.secrets_encrypted)),
  };
}

/** A TCP monitor's port, kept in its config (section M13 B). */
export function tcpPortOf(row: Pick<MonitorRow, 'config'>): number {
  const port = (row.config as { port?: unknown } | null)?.port;
  return typeof port === 'number' ? port : 0;
}

/**
 * The target as alerts and webhooks state it: the URL, `tcp://host:port`, or null for a heartbeat (it has
 * no address; the job calls Watchdog).
 */
export function monitorTargetLabel(row: Pick<MonitorRow, 'type' | 'url' | 'target_host' | 'config'>): string | null {
  if (row.type === 'http') return row.url;
  if (row.type === 'tcp') {
    const host = row.target_host ?? '';
    return `tcp://${host.includes(':') ? `[${host}]` : host}:${tcpPortOf(row)}`;
  }
  return null;
}

/** The validated HTTP config from the stored JSON, without bookkeeping fields such as secretHeaderNames. */
export function storedConfig(json: unknown): HttpConfig {
  return HttpConfig.parse(typeof json === 'object' && json !== null ? json : {});
}

/**
 * Stored JSON the worker wrote, if it still has the shape the UI expects; a row from an older worker reads as
 * null. Zod strips unknown keys, so only the listed fields ever leave the server.
 */
function parsedOrNull<T>(schema: z.ZodType<T>, json: unknown): T | null {
  const result = schema.safeParse(json);
  return result.success ? result.data : null;
}
