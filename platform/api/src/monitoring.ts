import type { Monitoring } from './contract.js';
import { getCostSummary } from './cost-summary.js';
import { type HealthCheckDeps, runHealthChecks } from './system-health.js';

export type MonitoringDeps = HealthCheckDeps;

export const getMonitoring = async (deps: MonitoringDeps): Promise<Monitoring> => {
  const [health, cost] = await Promise.all([runHealthChecks(deps), getCostSummary({ db: deps.db })]);
  return { health, cost };
};
