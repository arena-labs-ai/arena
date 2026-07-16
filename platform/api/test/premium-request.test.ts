import { describe, expect, it } from 'vitest';
import type { PremiumRequestInput } from '../src/contract.js';
import {
  buildPremiumRequestSlackText,
  isWithinRateWindow,
  PREMIUM_REQUEST_WINDOW_MS,
} from '../src/routes/premium-request.js';

const INPUT: PremiumRequestInput = {
  fullName: 'Ada Lovelace',
  workEmail: 'ada@example.com',
  companyName: 'Analytical Engines',
  companySize: '11–50 employees',
  role: 'Head of Security',
  primaryUseCase: 'Security research',
};

const AUTH = { sub: 'kc-123', email: 'ada@example.com', name: 'Ada Lovelace' };

describe('buildPremiumRequestSlackText', () => {
  it('includes every form field and the signed-in identity', () => {
    const text = buildPremiumRequestSlackText(INPUT, AUTH);
    for (const value of Object.values(INPUT)) {
      expect(text).toContain(value);
    }
    expect(text).toContain('kc-123');
  });

  it('surfaces the key fields Ofir asked for: work email, company size, use case, requester', () => {
    const text = buildPremiumRequestSlackText(INPUT, AUTH);
    expect(text).toContain('ada@example.com');
    expect(text).toContain('11–50 employees');
    expect(text).toContain('Security research');
    expect(text).toContain('Requested by: Ada Lovelace <ada@example.com> (kc-123)');
  });
});

describe('isWithinRateWindow', () => {
  it('lets the first request through (no prior send)', () => {
    expect(isWithinRateWindow(undefined, 1_000_000, PREMIUM_REQUEST_WINDOW_MS)).toBe(false);
  });

  it('blocks a second request inside the window and allows it after', () => {
    const lastSent = 1_000_000;
    expect(isWithinRateWindow(lastSent, lastSent + PREMIUM_REQUEST_WINDOW_MS - 1, PREMIUM_REQUEST_WINDOW_MS)).toBe(
      true,
    );
    expect(isWithinRateWindow(lastSent, lastSent + PREMIUM_REQUEST_WINDOW_MS, PREMIUM_REQUEST_WINDOW_MS)).toBe(false);
  });
});
