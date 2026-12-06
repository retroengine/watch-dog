import { HttpConfig, worstCaseDetectSeconds, type MonitorDto, type MonitorStatus } from '@watchdog/shared';
import { maskHeaders, parseStoredSecrets } from '../crypto';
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
    degraded: row.degraded,
    lastCheckedAt: row.last_checked_at?.toISOString() ?? null,
    nextCheckAt: row.next_check_at.toISOString(),
    config: storedConfig(row.config),
    secretHeaders: maskHeaders(parseStoredSecrets(row.secrets_encrypted)),
    channelIds,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

/** The validated HTTP config from the stored JSON, without bookkeeping fields such as secretHeaderNames. */
export function storedConfig(json: unknown): HttpConfig {
  return HttpConfig.parse(typeof json === 'object' && json !== null ? json : {});
}
