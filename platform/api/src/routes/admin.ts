import { and, asc, count, desc, eq, ilike, max, ne } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ApiPrefix } from '../contract.js';
import type { Db } from '../db.js';
import { labInstances, labs } from '../schema.js';
import { requireAuth } from './helpers.js';
import { liveLabIdSet } from './lab-queries.js';
import type { AdminInstanceRow } from '../schemas/admin.js';
import { SetGlobalInputSchema } from '../schemas/admin.js';
import { toLabDto } from '../serializers.js';

const ADMIN_PAGE_SIZE = 20;

// Escape LIKE metacharacters so a search term matches as a literal substring.
// Postgres ILIKE treats % and _ as wildcards; \ is the default escape char.
const escapeLike = (value: string): string => value.replace(/[\\%_]/g, '\\$&');

const SubParamSchema = z.object({ sub: z.string().min(1) });
const PageQuerySchema = z.object({ page: z.coerce.number().int().positive().default(1) });
const UserLabsQuerySchema = PageQuerySchema.extend({
  search: z.string().default(''),
  sort: z.enum(['createdAt', 'updatedAt']).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
});
const UsersQuerySchema = PageQuerySchema.extend({
  search: z.string().default(''),
  plan: z.enum(['premium', 'free']).optional(),
  // Only ever sent as 'true'; absent → false.
  hasRunning: z.coerce.boolean().default(false),
  hasLabs: z.coerce.boolean().default(false),
});

// Admin endpoints are gated here in the handler (not just by the nav) so a
// non-admin hitting the URL directly is rejected. Returns null when allowed.
const rejectIfNotAdmin = (request: FastifyRequest, reply: FastifyReply): FastifyReply | null => {
  const auth = requireAuth(request);
  if (!auth.isAdmin) {
    return reply.code(403).send({ error: 'forbidden', message: 'Admin access required' });
  }
  return null;
};

export const registerAdminRoutes = (instance: FastifyInstance, db: Db): void => {
  instance.get(`${ApiPrefix}/admin/users`, async (request, reply) => {
    if (rejectIfNotAdmin(request, reply)) return reply;
    const { page, search, plan, hasRunning, hasLabs } = UsersQuerySchema.parse(request.query);
    const term = search.trim();

    // Subjects with at least one non-deleted lab whose ownerEmail matches the
    // term. Kept as a separate query (not a WHERE on the aggregation below) for
    // two reasons: filtering labs by email before the groupBy would make
    // labCount/lastActiveAt reflect only the matching-email labs rather than the
    // subject's full totals; and matching every recorded ownerEmail (not just the
    // representative max()) still finds a subject whose labs carry an old address
    // after an email change.
    const matchingSubs =
      term === ''
        ? null
        : new Set(
            (
              await db
                .selectDistinct({ sub: labs.ownerSub })
                .from(labs)
                .where(and(ne(labs.status, 'deleted'), ilike(labs.ownerEmail, `%${escapeLike(term)}%`)))
            ).map(row => row.sub),
          );

    // Aggregate every owner with full counts, then filter/sort/page in app.
    const owners = await db
      .select({
        sub: labs.ownerSub,
        // Group by sub alone — one subject can own labs under different recorded
        // emails (email change in Keycloak), and grouping by both would split a
        // person into duplicate rows with divided counts. email is just a display
        // label, so any of the subject's recorded emails will do.
        email: max(labs.ownerEmail),
        labCount: count(),
        lastActiveAt: max(labs.updatedAt),
      })
      .from(labs)
      .where(ne(labs.status, 'deleted'))
      .groupBy(labs.ownerSub);

    // Fetch all running user instances and group by owner — the embedded list
    // drives both the count and the expander.
    const runningRows = await db
      .select({ ownerSub: labs.ownerSub, instance: labInstances, labName: labs.name })
      .from(labInstances)
      .innerJoin(labs, eq(labInstances.labId, labs.id))
      .where(and(eq(labInstances.status, 'running'), eq(labInstances.kind, 'user')))
      .orderBy(desc(labInstances.createdAt));
    const runningByOwner = new Map<string, AdminInstanceRow[]>();
    for (const row of runningRows) {
      const list = runningByOwner.get(row.ownerSub) ?? [];
      list.push({ ...row.instance, labName: row.labName });
      runningByOwner.set(row.ownerSub, list);
    }

    const summaries = owners
      .map(owner => ({
        sub: owner.sub,
        // max() is typed nullable, but a grouped row always has ≥1 lab and email
        // is NOT NULL — fall back to sub only to satisfy the type.
        email: owner.email ?? owner.sub,
        // role/isAdmin live in Keycloak tokens, not the labs table — placeholder
        // until a users table exists. Counts/timestamps are real.
        role: 'free' as const,
        isAdmin: false,
        labCount: Number(owner.labCount),
        runningInstances: runningByOwner.get(owner.sub) ?? [],
        lastActiveAt: owner.lastActiveAt,
      }))
      .filter(summary => !matchingSubs || matchingSubs.has(summary.sub))
      .filter(summary => !plan || summary.role === plan)
      .filter(summary => !hasRunning || summary.runningInstances.length > 0)
      .filter(summary => !hasLabs || summary.labCount > 0)
      .sort((left, right) => (right.lastActiveAt?.getTime() ?? 0) - (left.lastActiveAt?.getTime() ?? 0));

    const offset = (page - 1) * ADMIN_PAGE_SIZE;
    return {
      items: summaries.slice(offset, offset + ADMIN_PAGE_SIZE),
      page,
      pageSize: ADMIN_PAGE_SIZE,
      total: summaries.length,
    };
  });

  instance.get(`${ApiPrefix}/admin/users/:sub/labs`, async (request, reply) => {
    if (rejectIfNotAdmin(request, reply)) return reply;
    const { sub } = SubParamSchema.parse(request.params);
    const { page, search, sort, order } = UserLabsQuerySchema.parse(request.query);
    const offset = (page - 1) * ADMIN_PAGE_SIZE;
    const term = search.trim();
    const searchFilter = term === '' ? undefined : ilike(labs.name, `%${escapeLike(term)}%`);
    const whereClause = and(eq(labs.ownerSub, sub), ne(labs.status, 'deleted'), searchFilter);

    const sortColumn = sort === 'updatedAt' ? labs.updatedAt : labs.createdAt;
    const orderBy = order === 'asc' ? asc(sortColumn) : desc(sortColumn);
    const rows = await db.select().from(labs).where(whereClause).orderBy(orderBy).limit(ADMIN_PAGE_SIZE).offset(offset);
    const totalRows = await db.select({ value: count() }).from(labs).where(whereClause);
    const liveLabs = await liveLabIdSet(
      db,
      rows.map(row => row.id),
    );

    return {
      items: rows.map(row => toLabDto(row, liveLabs.has(row.id))),
      page,
      pageSize: ADMIN_PAGE_SIZE,
      total: Number(totalRows[0]?.value ?? 0),
    };
  });

  // Headline total of running user instances across all users (for the count
  // badge). Excludes kind='validation' (ephemeral post-build verification infra).
  instance.get(`${ApiPrefix}/admin/instances`, async (request, reply) => {
    if (rejectIfNotAdmin(request, reply)) return reply;
    const rows = await db
      .select({ value: count() })
      .from(labInstances)
      .where(and(eq(labInstances.status, 'running'), eq(labInstances.kind, 'user')));
    return { totalRunning: Number(rows[0]?.value ?? 0) };
  });

  instance.patch(`${ApiPrefix}/admin/labs/:id/global`, async (request, reply) => {
    if (rejectIfNotAdmin(request, reply)) return reply;
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    const { isGlobal } = SetGlobalInputSchema.parse(request.body);

    // Publishing requires a finished build — only 'ready' carries a usable
    // imageUri/manifest, so the clone path (POST /arena-labs/:id/use) can produce
    // a runnable copy. Draft/building/verifying/failed labs would enter the
    // catalog non-launchable. This mirrors the 'template_not_ready' gate on the
    // clone route. Un-publishing is unrestricted.
    if (isGlobal) {
      const target = await db
        .select()
        .from(labs)
        .where(and(eq(labs.id, id), ne(labs.status, 'deleted')));
      const lab = target[0];
      if (!lab) {
        return reply.code(404).send({ error: 'not_found' });
      }
      if (lab.status !== 'ready') {
        return reply
          .code(409)
          .send({ error: 'lab_not_ready', message: `lab must be built to publish (status: ${lab.status})` });
      }
    }

    const updated = await db
      .update(labs)
      .set({ isGlobal, updatedAt: new Date() })
      .where(and(eq(labs.id, id), ne(labs.status, 'deleted')))
      .returning();
    const row = updated[0];
    if (!row) {
      return reply.code(404).send({ error: 'not_found' });
    }
    return toLabDto(row);
  });
};
