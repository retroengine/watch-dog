import type { HttpMonitorDto } from '@watchdog/shared';
import { describe, expect, it } from 'vitest';
import {
  formValuesFrom,
  newFormValues,
  textToStatusList,
  textToValue,
  toCreateInput,
  toTestRun,
  toUpdateInput,
  valueToText,
} from './monitor-form';

const dto = (overrides: Partial<HttpMonitorDto> = {}): HttpMonitorDto => {
  const base = newFormValues();
  return {
    id: 'a3b1c2d4-0000-4000-8000-000000000001',
    name: 'Shop',
    type: 'http',
    url: 'https://shop.example/',
    intervalSeconds: 300,
    timeoutMs: 10_000,
    failureThreshold: 3,
    recoveryThreshold: 2,
    retryDelaySeconds: 30,
    reminderMinutes: null,
    slowThresholdMs: null,
    slowAlerts: false,
    apdexTMs: 500,
    sslWarnDays: 14,
    worstCaseDetectSeconds: 390,
    status: 'up',
    isPaused: false,
    suspendedReason: null,
    degraded: false,
    lastCheckedAt: null,
    lastCheck: null,
    certificate: null,
    nextCheckAt: '2026-12-09T10:00:00.000Z',
    config: base.config,
    secretHeaders: [{ name: 'Authorization', value: '••••4f2a' }],
    channelIds: [],
    publicId: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
};

describe('a new monitor form', () => {
  it('starts from the shared schema defaults, with only name and address empty', () => {
    const v = newFormValues();
    expect(v).toMatchObject({ name: '', url: '', intervalSeconds: 300, failureThreshold: 3, retryDelaySeconds: 30 });
    expect(v.config.expectedStatus).toEqual(['2xx']);
  });
});

describe('secret headers in the form', () => {
  it('never carry the stored (masked) value: only the name, with null meaning keep it', () => {
    const v = formValuesFrom(dto());
    expect(v.secretHeaders).toEqual([{ name: 'Authorization', value: null }]);
    expect(JSON.stringify(v)).not.toContain('4f2a');
  });

  it('are sent as null when unchanged, so the server keeps them, and as text when replaced', () => {
    const v = formValuesFrom(dto());
    expect(toUpdateInput(v).secretHeaders).toEqual([{ name: 'Authorization', value: null }]);
    v.secretHeaders[0]!.value = 'Bearer new';
    expect(toUpdateInput(v).secretHeaders).toEqual([{ name: 'Authorization', value: 'Bearer new' }]);
  });

  it('are left out of a test run when unchanged, and named so the panel can say so', () => {
    const v = formValuesFrom(
      dto({
        secretHeaders: [
          { name: 'Authorization', value: '••••4f2a' },
          { name: 'X-Key', value: '••••' },
        ],
      }),
    );
    v.secretHeaders[1]!.value = 'typed';
    const { monitor, skippedSecrets } = toTestRun(v);
    expect(monitor.secretHeaders).toEqual([{ name: 'X-Key', value: 'typed' }]);
    expect(skippedSecrets).toEqual(['Authorization']);
  });
});

describe('JSON assertion values', () => {
  it('round-trip through the text input without changing type', () => {
    for (const value of ['ok', '5', 'true', 5, true, null, ['a'], { n: 1 }, '"quoted"']) {
      expect(textToValue(valueToText(value))).toEqual(value);
    }
  });

  it('read typed text as JSON when it parses, and as plain text otherwise', () => {
    expect(textToValue('5')).toBe(5);
    expect(textToValue('"5"')).toBe('5');
    expect(textToValue('healthy')).toBe('healthy');
  });

  it('drop the value for exists and not_exists, and convert the rest', () => {
    const v = newFormValues();
    v.name = 'API';
    v.url = 'https://api.example/health';
    v.config.jsonAssertions = [
      { path: 'status', op: 'eq', value: 'ok' },
      { path: 'items', op: 'length_gt', value: '0' },
      { path: 'error', op: 'not_exists', value: 'ignored' },
    ];
    expect(toCreateInput(v).config.jsonAssertions).toEqual([
      { path: 'status', op: 'eq', value: 'ok' },
      { path: 'items', op: 'length_gt', value: 0 },
      { path: 'error', op: 'not_exists' },
    ]);
  });
});

describe('the rest of the conversion', () => {
  it('sends empty optional text as null, and never sends type in an update', () => {
    const v = formValuesFrom(dto());
    v.config.body = '';
    v.config.expectFinalUrl = '';
    const update = toUpdateInput(v);
    expect(update.config?.body).toBeNull();
    expect(update.config?.expectFinalUrl).toBeNull();
    expect(update).not.toHaveProperty('type');
  });

  it('reads expected statuses from one line of text', () => {
    expect(textToStatusList('200, 301 ,2xx  404')).toEqual(['200', '301', '2xx', '404']);
  });
});
