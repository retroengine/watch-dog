import { describe, expect, it } from 'vitest';
import { worstCaseDetectSeconds, type DetectionSettings } from './detect-time';

// The monitor defaults from section 8.3.
const defaults: DetectionSettings = {
  intervalSeconds: 300,
  failureThreshold: 3,
  retryDelaySeconds: 30,
  timeoutMs: 10_000,
};

describe('worstCaseDetectSeconds', () => {
  it('gives 390 seconds for the default monitor settings', () => {
    expect(worstCaseDetectSeconds(defaults)).toBe(390);
  });

  it('gives interval plus timeout when a single failure confirms the outage', () => {
    expect(worstCaseDetectSeconds({ ...defaults, failureThreshold: 1 })).toBe(300 + 10);
  });

  it('adds one retry delay plus one timeout for each step the threshold rises', () => {
    const step = defaults.retryDelaySeconds + defaults.timeoutMs / 1000;
    for (let threshold = 1; threshold < 6; threshold++) {
      const lower = worstCaseDetectSeconds({ ...defaults, failureThreshold: threshold });
      const higher = worstCaseDetectSeconds({ ...defaults, failureThreshold: threshold + 1 });
      expect(higher - lower).toBe(step);
    }
  });
});
