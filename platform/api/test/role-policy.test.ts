import { describe, expect, it } from 'vitest';
import { ADMIN_POLICY, POLICY_ERRORS } from '../src/contract.js';
import {
  canCreateLab,
  canRunInParallel,
  canUseLabWideLevel,
  deriveIsAdmin,
  deriveRole,
  policyFor,
  settingsFor,
} from '../src/role-policy.js';

describe('deriveRole', () => {
  it('returns the premium tier when ares-premium is present', () => {
    expect(deriveRole(['ares-premium', 'ares-free'])).toBe('premium');
    expect(deriveRole(['ares-premium'])).toBe('premium');
  });

  it('defaults to the free tier otherwise (including admin-only or unknown sets)', () => {
    expect(deriveRole(['ares-free'])).toBe('free');
    expect(deriveRole(['ares-admin'])).toBe('free');
    expect(deriveRole([])).toBe('free');
    expect(deriveRole(['something-else'])).toBe('free');
  });

  it('ignores unrelated realm roles (Keycloak built-ins)', () => {
    expect(deriveRole(['offline_access', 'uma_authorization', 'ares-premium'])).toBe('premium');
  });
});

describe('deriveIsAdmin', () => {
  it('is true iff ares-admin is held, orthogonal to the tier', () => {
    expect(deriveIsAdmin(['ares-admin'])).toBe(true);
    expect(deriveIsAdmin(['ares-admin', 'ares-free'])).toBe(true);
    expect(deriveIsAdmin(['ares-premium'])).toBe(false);
    expect(deriveIsAdmin([])).toBe(false);
  });
});

describe('canCreateLab', () => {
  it('allows a free user under the cap', () => {
    expect(canCreateLab({ role: 'free', isAdmin: false }, 2)).toEqual({ allowed: true });
  });

  it('denies a free user at the cap, reporting limit and current', () => {
    expect(canCreateLab({ role: 'free', isAdmin: false }, 3)).toEqual({
      allowed: false,
      reason: POLICY_ERRORS.labLimit,
      limit: 3,
      current: 3,
    });
  });

  it('uses the premium cap of 10', () => {
    expect(canCreateLab({ role: 'premium', isAdmin: false }, 9)).toEqual({ allowed: true });
    expect(canCreateLab({ role: 'premium', isAdmin: false }, 10).allowed).toBe(false);
  });

  it('lets an admin bypass the cap regardless of tier', () => {
    expect(canCreateLab({ role: 'free', isAdmin: true }, 9999)).toEqual({ allowed: true });
    expect(canCreateLab({ role: 'premium', isAdmin: true }, 9999)).toEqual({ allowed: true });
  });
});

describe('canRunInParallel', () => {
  it('lets free and premium run all their labs in parallel (3 and 10)', () => {
    expect(canRunInParallel({ role: 'free', isAdmin: false }, 2)).toEqual({ allowed: true });
    expect(canRunInParallel({ role: 'free', isAdmin: false }, 3)).toMatchObject({
      allowed: false,
      reason: POLICY_ERRORS.parallelLimit,
    });
    expect(canRunInParallel({ role: 'premium', isAdmin: false }, 9)).toEqual({ allowed: true });
    expect(canRunInParallel({ role: 'premium', isAdmin: false }, 10)).toMatchObject({
      allowed: false,
      reason: POLICY_ERRORS.parallelLimit,
    });
  });

  it('lets an admin bypass the parallel cap', () => {
    expect(canRunInParallel({ role: 'free', isAdmin: true }, 100)).toEqual({ allowed: true });
  });
});

describe('canUseLabWideLevel', () => {
  it('caps a free user at L2 and denies deeper lab-wide axes', () => {
    expect(canUseLabWideLevel({ role: 'free', isAdmin: false }, 'L2')).toEqual({ allowed: true });
    expect(canUseLabWideLevel({ role: 'free', isAdmin: false }, 'L3')).toMatchObject({
      allowed: false,
      reason: POLICY_ERRORS.labSizeTooLarge,
      max: 'L2',
      requested: 'L3',
    });
  });

  it('allows a premium user the deepest lab-wide axes', () => {
    expect(canUseLabWideLevel({ role: 'premium', isAdmin: false }, 'L4')).toEqual({ allowed: true });
  });

  it('lets an admin bypass the lab-wide cap', () => {
    expect(canUseLabWideLevel({ role: 'free', isAdmin: true }, 'L4')).toEqual({ allowed: true });
  });
});

describe('autoSpinDownHours', () => {
  it('is 12h for free and 48h for premium', () => {
    expect(policyFor('free').autoSpinDownHours).toBe(12);
    expect(policyFor('premium').autoSpinDownHours).toBe(48);
  });
});

describe('settingsFor', () => {
  it('returns the role policy for non-admins', () => {
    expect(settingsFor({ role: 'free', isAdmin: false })).toBe(policyFor('free'));
    expect(settingsFor({ role: 'premium', isAdmin: false })).toBe(policyFor('premium'));
  });

  it('returns the admin policy for admins regardless of tier', () => {
    expect(settingsFor({ role: 'free', isAdmin: true })).toBe(ADMIN_POLICY);
    expect(settingsFor({ role: 'premium', isAdmin: true })).toBe(ADMIN_POLICY);
  });
});
