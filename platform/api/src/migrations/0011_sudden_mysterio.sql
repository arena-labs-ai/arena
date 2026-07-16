ALTER TABLE "labs" ADD COLUMN "is_global" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "labs" ADD COLUMN "cloned_from" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "labs_owner_cloned_from_uniq" ON "labs" USING btree ("owner_sub","cloned_from") WHERE status <> 'deleted' AND cloned_from IS NOT NULL;