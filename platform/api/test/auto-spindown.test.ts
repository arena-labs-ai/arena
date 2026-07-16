import { describe, expect, it } from 'vitest';
import { ADMIN_POLICY } from '../src/contract.js';
import { computeUserLabInstanceExpiry, computeValidationLabExpiry } from '../src/lab-instance-expiry.js';
import { policyFor } from '../src/role-policy.js';

const HOUR_MS = 60 * 60 * 1000;
const launchedAt = new Date('2026-01-01T00:00:00.000Z');

describe('computeUserLabInstanceExpiry', () => {
  it('expires a free instance after the free policy hours', () => {
    expect(computeUserLabInstanceExpiry({ role: 'free', isAdmin: false }, launchedAt)).toEqual(
      new Date(launchedAt.getTime() + policyFor('free').autoSpinDownHours * HOUR_MS),
    );
  });

  it('expires a premium instance after the premium policy hours', () => {
    expect(computeUserLabInstanceExpiry({ role: 'premium', isAdmin: false }, launchedAt)).toEqual(
      new Date(launchedAt.getTime() + policyFor('premium').autoSpinDownHours * HOUR_MS),
    );
  });

  it('uses the admin policy hours for admins regardless of tier', () => {
    const expected = new Date(launchedAt.getTime() + ADMIN_POLICY.autoSpinDownHours * HOUR_MS);
    expect(computeUserLabInstanceExpiry({ role: 'free', isAdmin: true }, launchedAt)).toEqual(expected);
    expect(computeUserLabInstanceExpiry({ role: 'premium', isAdmin: true }, launchedAt)).toEqual(expected);
  });
});

describe('computeValidationLabExpiry', () => {
  it('expires a validation instance 3h after launch', () => {
    expect(computeValidationLabExpiry(launchedAt)).toEqual(new Date(launchedAt.getTime() + 3 * HOUR_MS));
  });
});
