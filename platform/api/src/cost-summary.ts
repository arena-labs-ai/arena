import { and, count, desc, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Db } from './db.js';
import { labs } from './schema.js';
import type { CostSummary, CostTopLab, CostTopOwner, CostWindow } from './schemas/cost-summary.js';

// Lab generation-cost summary for the admin endpoint. This is the reusable unit
// — the HTTP route is one caller; a future scheduled alerter imports
// getCostSummary directly (no HTTP/auth) to threshold spend per window and catch
// expensive labs / new accounts running up cost.
//
// Cost is attributed to a lab's `created_at` (close enough to build time). Soft-
// deleted labs are included — the generation cost was spent regardless of later
// deletion. Windowed top-N is for outliers, so threshold alerts work as long as
// the threshold is selective (fewer than TOP_N crossers in a window).

export type CostSummaryDeps = { db: Db };

const TOP_N = 30;

// Window boundaries — pure, exported for tests.
export const startOfUtcMonth = (now: Date): Date => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
export const daysAgo = (now: Date, days: number): Date => new Date(now.getTime() - days * 24 * 60 * 60 * 1000);

// A raw sql aggregate (min(timestamptz)) skips Drizzle's timestamp→Date column
// mapping, so postgres-js returns it as a string — calling .toISOString() on
// that throws. Coerce defensively so a string, Date, or missing value all yield
// a valid ISO string (missing → epoch, the existing "unknown" sentinel).
export const isoFromDbTimestamp = (value: string | Date | null | undefined): string =>
  new Date(value ?? 0).toISOString();

// COALESCE so an empty set sums to 0 rather than NULL. SUM/AVG already ignore
// NULL costs (untracked labs), so they never count as a real 0.
const sumCost = sql<number>`coalesce(sum(${labs.generationCostUsd}), 0)`;

const allTimeScalars = async (db: Db): Promise<CostSummary['allTime']> => {
  const [row] = await db
    .select({
      totalUsd: sumCost,
      tracked: count(labs.generationCostUsd), // count(col) ignores NULL → tracked labs
      total: count(),
      avgPerLabUsd: sql<number>`coalesce(avg(${labs.generationCostUsd}), 0)`,
    })
    .from(labs);
  const tracked = row?.tracked ?? 0;
  return {
    totalUsd: row?.totalUsd ?? 0,
    labsTracked: tracked,
    labsUntracked: (row?.total ?? 0) - tracked,
    avgPerLabUsd: row?.avgPerLabUsd ?? 0,
  };
};

const topLabsInWindow = async (db: Db, since: Date): Promise<CostTopLab[]> => {
  const rows = await db
    .select({ labId: labs.id, name: labs.name, ownerEmail: labs.ownerEmail, costUsd: labs.generationCostUsd })
    .from(labs)
    .where(and(isNotNull(labs.generationCostUsd), gte(labs.createdAt, since)))
    .orderBy(desc(labs.generationCostUsd))
    .limit(TOP_N);
  return rows.map(r => ({ labId: r.labId, name: r.name, ownerEmail: r.ownerEmail, costUsd: r.costUsd ?? 0 }));
};

const topOwnersInWindow = async (db: Db, since: Date): Promise<CostTopOwner[]> => {
  const owners = await db
    .select({ ownerEmail: labs.ownerEmail, totalUsd: sumCost, labCount: count() })
    .from(labs)
    .where(and(isNotNull(labs.generationCostUsd), gte(labs.createdAt, since)))
    .groupBy(labs.ownerEmail)
    .orderBy(desc(sumCost))
    .limit(TOP_N);
  if (owners.length === 0) return [];

  // firstLabAt is the owner's ALL-TIME earliest lab (new-customer signal), so it
  // must be queried unwindowed, not derived from the windowed rows above.
  const emails = owners.map(o => o.ownerEmail);
  // firstLabAt comes back as a string (see isoFromDbTimestamp) — typed honestly.
  const firsts = await db
    .select({ ownerEmail: labs.ownerEmail, firstLabAt: sql<string>`min(${labs.createdAt})` })
    .from(labs)
    .where(inArray(labs.ownerEmail, emails))
    .groupBy(labs.ownerEmail);
  const firstByEmail = new Map(firsts.map(f => [f.ownerEmail, f.firstLabAt]));

  return owners.map(o => ({
    ownerEmail: o.ownerEmail,
    totalUsd: o.totalUsd,
    labCount: o.labCount,
    firstLabAt: isoFromDbTimestamp(firstByEmail.get(o.ownerEmail)),
  }));
};

const windowSummary = async (db: Db, since: Date): Promise<CostWindow> => {
  const [totalRow, topLabs, topOwners] = await Promise.all([
    db.select({ totalUsd: sumCost }).from(labs).where(gte(labs.createdAt, since)),
    topLabsInWindow(db, since),
    topOwnersInWindow(db, since),
  ]);
  return { since: since.toISOString(), totalUsd: totalRow[0]?.totalUsd ?? 0, topLabs, topOwners };
};

export const getCostSummary = async (deps: CostSummaryDeps, now: Date = new Date()): Promise<CostSummary> => {
  const { db } = deps;
  const [allTime, currentMonth, trailing30d] = await Promise.all([
    allTimeScalars(db),
    windowSummary(db, startOfUtcMonth(now)),
    windowSummary(db, daysAgo(now, 30)),
  ]);
  return { checkedAt: now.toISOString(), allTime, windows: { currentMonth, trailing30d } };
};
