import type { Difficulty, Framework, Lab } from '@arena/api/contract';
import { FRAMEWORK_LABELS } from '../../../lib/wizard-config.js';

export const titleCase = (value: string): string => value.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

// Per-lab display/filter dimensions, kept consistent between the cards and filters.
// Difficulty is already the "L1–L4" level (per the contract taxonomy).
export const labLevel = (lab: Lab): Difficulty => lab.config.exploits[0]?.level ?? 'L2';
export const labTheme = (lab: Lab): string => lab.config.flavor.theme;
export const labFramework = (lab: Lab): Framework => lab.config.techStack.backend;
export const frameworkLabel = (lab: Lab): string => FRAMEWORK_LABELS[lab.config.techStack.backend];
