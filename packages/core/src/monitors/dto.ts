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
import type { z } from 'zod';
import type { MonitorRow } from './types';

/** The only function that decides what of a monitor leaves the server. Secret values never do. */
export function toMonitorDto(row: MonitorRow, channelIds: string[] = []): MonitorDto {
  return {
    id: row.id,
    name: row.name,
    type: 'http',
    url: row.url ?? '',
    intervalSeconds: row.interval_seconds,
    timeoutMs: row.timeout_ms,
    failureThreshold: row.failure_threshold,
    recoveryThreshold: row.recovery_threshold,
    retryDelaySeconds: row.retry_delay_seconds,
    reminderMinutes: row.reminder_minutes,
    slowThresholdMs: row.slow_threshold_ms,
    slowAlerts: row.slow_alerts,
    apdexTMs: row.apdex_t_ms,
    sslWarnDays: row.ssl_warn_days,
    worstCaseDetectSeconds: worstCaseDetectSeconds({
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
    certificate: parsedOrNull(Certificate, row.ssl_info),
    nextCheckAt: row.next_check_at.toISOString(),
    config: storedConfig(row.config),
    secretHeaders: maskHeaders(parseStoredSecrets(row.secrets_encrypted)),
    channelIds,
    publicId: row.public_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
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
