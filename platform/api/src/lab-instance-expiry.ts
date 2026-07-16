import { settingsFor, type PolicySubject } from './role-policy.js';

const VALIDATION_LAB_SPINDOWN_HOURS = 3;

const hoursFromLaunch = (launchedAt: Date, hours: number): Date =>
  new Date(launchedAt.getTime() + hours * 60 * 60 * 1000);

// User/admin instances: TTL from the owner's policy.
export const computeUserLabInstanceExpiry = (subject: PolicySubject, launchedAt: Date): Date =>
  hoursFromLaunch(launchedAt, settingsFor(subject).autoSpinDownHours);

// Validation instances: fixed TTL.
export const computeValidationLabExpiry = (launchedAt: Date): Date =>
  hoursFromLaunch(launchedAt, VALIDATION_LAB_SPINDOWN_HOURS);
