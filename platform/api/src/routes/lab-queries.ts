import { and, count, eq, inArray, ne } from 'drizzle-orm';
import type { AuthContext } from '../auth.js';
import type { Db, DbTx } from '../db.js';
import { labInstances, labs, type LabRow } from '../schema.js';
import { isLabLive } from '../schemas/lab-rules.js';

// Which of these labs are "live", by the same isLabLive rule the detail view
// uses — one source of truth, so list and detail badges never disagree. Selects
// only kind/status (not credentials/urls), so list payloads stay lean.
export const liveLabIdSet = async (db: Db, labIds: string[]): Promise<Set<string>> => {
  if (labIds.length === 0) return new Set();
  const rows = await db
    .select({ labId: labInstances.labId, kind: labInstances.kind, status: labInstances.status })
    .from(labInstances)
    .where(inArray(labInstances.labId, labIds));
  const instancesByLab = new Map<
    string,
    { kind: (typeof rows)[number]['kind']; status: (typeof rows)[number]['status'] }[]
  >();
  for (const row of rows) {
    const list = instancesByLab.get(row.labId) ?? [];
    list.push({ kind: row.kind, status: row.status });
    instancesByLab.set(row.labId, list);
  }
  const liveLabIds = new Set<string>();
  for (const [labId, instances] of instancesByLab) {
    if (isLabLive(instances)) liveLabIds.add(labId);
  }
  return liveLabIds;
};

export const loadLabForUser = async (db: Db, id: string, auth: AuthContext): Promise<LabRow | null> => {
  const where = auth.isAdmin
    ? and(eq(labs.id, id), ne(labs.status, 'deleted'))
    : and(eq(labs.id, id), eq(labs.ownerSub, auth.sub), ne(labs.status, 'deleted'));
  const rows = await db.select().from(labs).where(where).limit(1);
  return rows[0] ?? null;
};

export const countOwnedLabs = async (db: Db, ownerSub: string): Promise<number> => {
  const rows = await db
    .select({ value: count() })
    .from(labs)
    .where(and(eq(labs.ownerSub, ownerSub), ne(labs.status, 'deleted')));
  return rows[0]?.value ?? 0;
};

export const countNonDestroyedInstancesForLab = async (db: Db, labId: string): Promise<number> => {
  // Mirrors blocksLabDeletion: an instance blocks lab deletion unless its infra is
  // gone. 'destroyed' and 'deleted' (destroyed-then-hidden) both qualify as gone.
  const rows = await db
    .select({ value: count() })
    .from(labInstances)
    .where(
      and(eq(labInstances.labId, labId), ne(labInstances.status, 'destroyed'), ne(labInstances.status, 'deleted')),
    );
  return rows[0]?.value ?? 0;
};

export const countRunningUserInstancesByOwner = async (db: Db | DbTx, ownerSub: string): Promise<number> => {
  const rows = await db
    .select({ value: count() })
    .from(labInstances)
    .innerJoin(labs, eq(labInstances.labId, labs.id))
    .where(
      and(
        eq(labs.ownerSub, ownerSub),
        ne(labs.status, 'deleted'),
        eq(labInstances.kind, 'user'),
        inArray(labInstances.status, ['provisioning', 'running']),
      ),
    );
  return rows[0]?.value ?? 0;
};
