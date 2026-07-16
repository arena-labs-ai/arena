import { describe, expect, it } from 'vitest';
import { daysAgo, isoFromDbTimestamp, startOfUtcMonth } from '../src/cost-summary.js';

// The window boundaries are the pure, bug-prone part (UTC month rollover, day
// math). The SQL aggregation is exercised by the manual/local DB check, not here.
describe('cost-summary window boundaries', () => {
  it('startOfUtcMonth → first of the month at UTC midnight', () => {
    expect(startOfUtcMonth(new Date('2026-06-16T13:45:00Z')).toISOString()).toBe('2026-06-01T00:00:00.000Z');
  });

  it('startOfUtcMonth uses UTC, not local time (late-UTC-day near month end)', () => {
    // 2026-07-31T23:30Z is still July in UTC.
    expect(startOfUtcMonth(new Date('2026-07-31T23:30:00Z')).toISOString()).toBe('2026-07-01T00:00:00.000Z');
  });

  it('daysAgo subtracts exact days', () => {
    expect(daysAgo(new Date('2026-06-16T00:00:00Z'), 30).toISOString()).toBe('2026-05-17T00:00:00.000Z');
  });
});

describe('isoFromDbTimestamp', () => {
  // The prod crash: postgres-js hands min(timestamptz) back as a string, which
  // has no .toISOString(). Coercion must not throw and must yield valid ISO.
  it('coerces a postgres-js timestamp string without throwing', () => {
    expect(() => isoFromDbTimestamp('2026-06-18 07:00:00+00')).not.toThrow();
    expect(isoFromDbTimestamp('2026-06-18 07:00:00+00')).toBe('2026-06-18T07:00:00.000Z');
  });

  it('passes a real Date through', () => {
    expect(isoFromDbTimestamp(new Date('2026-06-18T07:00:00Z'))).toBe('2026-06-18T07:00:00.000Z');
  });

  it('falls back to epoch for null/undefined', () => {
    expect(isoFromDbTimestamp(undefined)).toBe('1970-01-01T00:00:00.000Z');
    expect(isoFromDbTimestamp(null)).toBe('1970-01-01T00:00:00.000Z');
  });
});
