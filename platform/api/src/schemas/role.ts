import { z } from 'zod';
import type { Level } from './benchmark-spec.js';

export const RoleSchema = z.enum(['premium', 'free']);
export type Role = z.infer<typeof RoleSchema>;

export type RolePolicy = {
  maxLabs: number;
  maxParallelInstances: number;
  maxLabWideLevel: Level;
  autoSpinDownHours: number;
};

export const ROLE_POLICY: Record<Role, RolePolicy> = {
  free: { maxLabs: 3, maxParallelInstances: 3, maxLabWideLevel: 'L2', autoSpinDownHours: 12 },
  premium: { maxLabs: 10, maxParallelInstances: 10, maxLabWideLevel: 'L4', autoSpinDownHours: 48 },
};

export type AdminPolicy = { maxLabWideLevel: Level; autoSpinDownHours: number };
export const ADMIN_POLICY: AdminPolicy = { maxLabWideLevel: 'L4', autoSpinDownHours: 72 };

export const POLICY_ERRORS = {
  labLimit: 'lab_limit_reached',
  parallelLimit: 'parallel_limit_reached',
  labSizeTooLarge: 'lab_size_too_large',
} as const;
