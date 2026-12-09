import { describe, expect, it } from 'vitest';
import { componentStatus, overallStatus } from './overall-status';

describe('overallStatus', () => {
  it('reports maintenance when any component is in a window, even if another is down', () => {
    expect(overallStatus(['operational', 'maintenance'])).toBe('maintenance');
    expect(overallStatus(['down', 'maintenance'])).toBe('maintenance');
  });

  it('reports a major outage when every component is down', () => {
    expect(overallStatus(['down'])).toBe('major_outage');
    expect(overallStatus(['down', 'down', 'down'])).toBe('major_outage');
  });

  it('reports a partial outage when some components are down', () => {
    expect(overallStatus(['down', 'operational'])).toBe('partial_outage');
    expect(overallStatus(['down', 'degraded'])).toBe('partial_outage');
  });

  it('does not count an unknown component as down', () => {
    expect(overallStatus(['down', 'unknown'])).toBe('partial_outage');
  });

  it('reports degraded when nothing is down but something is slow', () => {
    expect(overallStatus(['operational', 'degraded'])).toBe('degraded');
  });

  it('reports operational when everything is up, unknown, or there are no components', () => {
    expect(overallStatus(['operational', 'operational'])).toBe('operational');
    expect(overallStatus(['operational', 'unknown'])).toBe('operational');
    expect(overallStatus([])).toBe('operational');
  });
});

describe('componentStatus', () => {
  const base = { status: 'up', degraded: false, isPaused: false, suspended: false, inMaintenance: false };

  it('shows an up monitor as operational, or degraded when it is slow', () => {
    expect(componentStatus(base)).toBe('operational');
    expect(componentStatus({ ...base, degraded: true })).toBe('degraded');
  });

  it('shows a down monitor as down', () => {
    expect(componentStatus({ ...base, status: 'down' })).toBe('down');
  });

  it('shows maintenance before anything else', () => {
    expect(componentStatus({ ...base, status: 'down', inMaintenance: true })).toBe('maintenance');
  });

  it('shows paused, suspended and never-checked monitors as unknown', () => {
    expect(componentStatus({ ...base, isPaused: true })).toBe('unknown');
    expect(componentStatus({ ...base, suspended: true })).toBe('unknown');
    expect(componentStatus({ ...base, status: 'pending' })).toBe('unknown');
  });
});
