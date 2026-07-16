import { describe, expect, it } from 'vitest';
import type { HealthComponent } from '../src/contract.js';
import { createPollerHealth, type PollerHealth } from '../src/poller.js';
import { evaluatePoller, overallStatus } from '../src/system-health.js';

const now = new Date('2026-01-01T00:00:00.000Z');
const POLL_INTERVAL_MS = 5000;

const component = (status: HealthComponent['status']): HealthComponent => ({
  name: status,
  status,
  latencyMs: null,
});

describe('overallStatus', () => {
  it('is the worst non-skipped component', () => {
    expect(overallStatus([component('ok'), component('degraded'), component('down')])).toBe('down');
    expect(overallStatus([component('ok'), component('degraded')])).toBe('degraded');
  });

  it('treats skipped as below ok, so all-skipped reports ok', () => {
    expect(overallStatus([component('skipped'), component('skipped')])).toBe('ok');
    expect(overallStatus([component('skipped'), component('ok')])).toBe('ok');
  });

  it('defaults to ok with no components', () => {
    expect(overallStatus([])).toBe('ok');
  });
});

describe('evaluatePoller', () => {
  const enabledHealth = (overrides: Partial<PollerHealth>): PollerHealth => ({
    ...createPollerHealth(),
    enabled: true,
    ...overrides,
  });

  it('is skipped when the poller is disabled', () => {
    expect(evaluatePoller(createPollerHealth(), POLL_INTERVAL_MS, now)).toMatchObject({ status: 'skipped' });
  });

  it('is degraded while warming up (no tick completed, no error)', () => {
    expect(evaluatePoller(enabledHealth({}), POLL_INTERVAL_MS, now)).toMatchObject({ status: 'degraded' });
  });

  it('is down when the first tick failed', () => {
    expect(evaluatePoller(enabledHealth({ lastError: 'boom' }), POLL_INTERVAL_MS, now)).toMatchObject({
      status: 'down',
    });
  });

  it('is ok when a recent tick succeeded', () => {
    const health = enabledHealth({ lastTickCompletedAt: new Date(now.getTime() - 3000) });
    expect(evaluatePoller(health, POLL_INTERVAL_MS, now)).toMatchObject({ status: 'ok' });
  });

  it('is down when the last successful tick is stale (> 4 intervals)', () => {
    const health = enabledHealth({ lastTickCompletedAt: new Date(now.getTime() - 60_000) });
    expect(evaluatePoller(health, POLL_INTERVAL_MS, now)).toMatchObject({ status: 'down' });
  });

  it('is degraded when a recent tick errored after an earlier success', () => {
    const health = enabledHealth({ lastTickCompletedAt: new Date(now.getTime() - 3000), lastError: 'transient' });
    expect(evaluatePoller(health, POLL_INTERVAL_MS, now)).toMatchObject({ status: 'degraded' });
  });
});
