import { describe, expect, it } from 'vitest';
import { formatTimeUntil } from '../src/lib/format-expiry.js';

const base = new Date('2026-06-09T12:00:00.000Z');
const fromBase = (hours: number, minutes = 0) => new Date(base.getTime() + (hours * 60 + minutes) * 60_000);

describe('formatTimeUntil', () => {
  it('formats hours and minutes', () => {
    expect(formatTimeUntil(fromBase(2, 14), base)).toBe('expires in 2h 14m');
  });

  it('drops the hours segment under an hour', () => {
    expect(formatTimeUntil(fromBase(0, 47), base)).toBe('expires in 47m');
  });

  it('shows <1m when under a minute remains', () => {
    expect(formatTimeUntil(new Date(base.getTime() + 30_000), base)).toBe('expires in <1m');
  });

  it('shows expiring… once the deadline has passed', () => {
    expect(formatTimeUntil(fromBase(-1), base)).toBe('expiring…');
  });

  it('treats the exact deadline as expiring…', () => {
    expect(formatTimeUntil(base, base)).toBe('expiring…');
  });
});
