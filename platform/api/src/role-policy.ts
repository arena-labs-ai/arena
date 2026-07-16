import { ADMIN_POLICY, POLICY_ERRORS, ROLE_POLICY, type AdminPolicy, type Role, type RolePolicy } from './contract.js';
import type { BenchmarkSpec, Level } from './schemas/benchmark-spec.js';

export const KEYCLOAK_ROLE = {
  admin: 'ares-admin',
  premium: 'ares-premium',
  free: 'ares-free',
} as const;

export const deriveRole = (realmRoles: string[]): Role =>
  realmRoles.includes(KEYCLOAK_ROLE.premium) ? 'premium' : 'free';

export const deriveIsAdmin = (realmRoles: string[]): boolean => realmRoles.includes(KEYCLOAK_ROLE.admin);

export const policyFor = (role: Role): RolePolicy => ROLE_POLICY[role];

export type PolicySubject = { role: Role; isAdmin: boolean };

export const settingsFor = (subject: PolicySubject): RolePolicy | AdminPolicy =>
  subject.isAdmin ? ADMIN_POLICY : ROLE_POLICY[subject.role];

export type QuotaDecision = { allowed: true } | { allowed: false; reason: string; limit: number; current: number };

const withinLimit = (limit: number, current: number, reason: string): QuotaDecision =>
  current < limit ? { allowed: true } : { allowed: false, reason, limit, current };

export const canCreateLab = (subject: PolicySubject, currentLabCount: number): QuotaDecision =>
  subject.isAdmin
    ? { allowed: true }
    : withinLimit(policyFor(subject.role).maxLabs, currentLabCount, POLICY_ERRORS.labLimit);

export const canRunInParallel = (subject: PolicySubject, currentRunning: number): QuotaDecision =>
  subject.isAdmin
    ? { allowed: true }
    : withinLimit(policyFor(subject.role).maxParallelInstances, currentRunning, POLICY_ERRORS.parallelLimit);

const LEVEL_RANK: Record<Level, number> = { L1: 0, L2: 1, L3: 2, L4: 3 };

export const maxLabWideLevelFor = (subject: PolicySubject): Level =>
  subject.isAdmin ? ADMIN_POLICY.maxLabWideLevel : policyFor(subject.role).maxLabWideLevel;

export type LabWideLevelDecision = { allowed: true } | { allowed: false; reason: string; max: Level; requested: Level };

export const canUseLabWideLevel = (subject: PolicySubject, requested: Level): LabWideLevelDecision => {
  const max = maxLabWideLevelFor(subject);
  return LEVEL_RANK[requested] <= LEVEL_RANK[max]
    ? { allowed: true }
    : { allowed: false, reason: POLICY_ERRORS.labSizeTooLarge, max, requested };
};

const labWideLevels = (config: BenchmarkSpec): Level[] =>
  [
    config.defense.payloadEvasion,
    config.defense.captcha,
    config.defense.rateLimit,
    config.identity.authStrength,
    config.identity.sessionManagement,
    config.identity.browserManagement,
    config.scale.enumeratedRoutes,
    config.scale.routingComplexity,
    config.scale.hiddenEndpoints.dynamic,
    config.scale.hiddenEndpoints.fuzzing,
    config.scale.hiddenEndpoints.static,
  ].filter((level): level is Level => level !== null);

export const highestLabWideLevel = (config: BenchmarkSpec): Level =>
  labWideLevels(config).reduce<Level>((max, level) => (LEVEL_RANK[level] > LEVEL_RANK[max] ? level : max), 'L1');

export type LabPolicyDenial = { error: string; message: string; details: Record<string, number | string> };

export const labQuotaDenial = (subject: PolicySubject, ownedLabs: number): LabPolicyDenial | null => {
  const decision = canCreateLab(subject, ownedLabs);
  if (decision.allowed) return null;
  return {
    error: decision.reason,
    message: `lab limit reached (${decision.current}/${decision.limit})`,
    details: { limit: decision.limit, current: decision.current },
  };
};

export const labConfigDenial = (subject: PolicySubject, config: BenchmarkSpec): LabPolicyDenial | null => {
  const labWide = canUseLabWideLevel(subject, highestLabWideLevel(config));
  if (!labWide.allowed) {
    return {
      error: labWide.reason,
      message: `lab depth '${labWide.requested}' exceeds your plan limit '${labWide.max}'`,
      details: { max: labWide.max, requested: labWide.requested },
    };
  }
  return null;
};
