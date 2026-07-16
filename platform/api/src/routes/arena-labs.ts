import { and, desc, eq, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ApiPrefix } from '../contract.js';
import type { Db } from '../db.js';
import { labConfigDenial, labQuotaDenial } from '../role-policy.js';
import { labs } from '../schema.js';
import { requireAuth, sendDenial } from './helpers.js';
import { countOwnedLabs } from './lab-queries.js';
import { toArenaCatalogDto, toLabDto } from '../serializers.js';

export const registerArenaLabsRoutes = (instance: FastifyInstance, db: Db): void => {
  // The curated catalog — any authenticated user can read it. Only built
  // ('ready') templates are listed, matching what POST :id/use will clone;
  // unbuilt ones (draft/building/verifying/failed) would just 'template_not_ready'.
  instance.get(`${ApiPrefix}/arena-labs`, async () => {
    const rows = await db
      .select()
      .from(labs)
      .where(and(eq(labs.isGlobal, true), eq(labs.status, 'ready')))
      .orderBy(desc(labs.createdAt));
    return rows.map(toArenaCatalogDto);
  });

  // Clone a global lab into a copy owned by the caller (independently deletable,
  // reuses the template's build). Idempotent: a second use returns the existing copy.
  instance.post(`${ApiPrefix}/arena-labs/:id/use`, async (request, reply) => {
    const auth = requireAuth(request);
    const { id } = z.object({ id: z.uuid() }).parse(request.params);

    const templateRows = await db
      .select()
      .from(labs)
      .where(and(eq(labs.id, id), eq(labs.isGlobal, true), ne(labs.status, 'deleted')));
    const template = templateRows[0];
    if (!template) {
      return reply.code(404).send({ error: 'not_found' });
    }
    // Only a finished build ('ready') carries a usable imageUri/manifest. Cloning a
    // still-building/failed template would copy that status verbatim with no active job,
    // leaving a clone that can never be spawned or refreshed.
    if (template.status !== 'ready') {
      return reply.code(409).send({ error: 'template_not_ready', message: 'template build is not complete' });
    }

    const existingRows = await db
      .select()
      .from(labs)
      .where(and(eq(labs.ownerSub, auth.sub), eq(labs.clonedFrom, id), ne(labs.status, 'deleted')));
    const existing = existingRows[0];
    if (existing) {
      return toLabDto(existing);
    }

    if (sendDenial(reply, labQuotaDenial(auth, await countOwnedLabs(db, auth.sub)))) return reply;
    if (sendDenial(reply, labConfigDenial(auth, template.config))) return reply;

    const inserted = await db
      .insert(labs)
      .values({
        ownerSub: auth.sub,
        ownerEmail: auth.email,
        name: template.name,
        config: template.config,
        // The clone has no instances of its own; it inherits the template's
        // built 'ready' state (runtime 'live' is derived from instances).
        status: 'ready',
        isGlobal: false,
        clonedFrom: id,
        imageUri: template.imageUri,
        manifest: template.manifest,
        spawnRunId: template.spawnRunId,
      })
      // The unique index makes this idempotent under concurrent requests: a
      // request that loses the race inserts nothing and returns the winner's clone.
      .onConflictDoNothing()
      .returning();
    const row = inserted[0];
    if (row) {
      return reply.code(201).send(toLabDto(row));
    }
    const racedRows = await db
      .select()
      .from(labs)
      .where(and(eq(labs.ownerSub, auth.sub), eq(labs.clonedFrom, id), ne(labs.status, 'deleted')));
    const raced = racedRows[0];
    if (!raced) {
      throw new Error('Template clone insert returned no row');
    }
    return toLabDto(raced);
  });
};
