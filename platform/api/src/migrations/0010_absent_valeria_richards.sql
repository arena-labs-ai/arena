ALTER TABLE "labs" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "labs" ALTER COLUMN "status" SET DATA TYPE text;--> statement-breakpoint
-- Runtime live/idle state is now derived from instances, not stored on the lab.
-- 'running'/'stopped' were never actually written to labs.status; fold any
-- stragglers back to 'ready' (built; live-ness is computed at read time).
UPDATE "labs" SET "status" = 'ready' WHERE "status" IN ('running', 'stopped');--> statement-breakpoint
DROP TYPE "public"."lab_status";--> statement-breakpoint
CREATE TYPE "public"."lab_status" AS ENUM('draft', 'building', 'verifying', 'ready', 'failed', 'deleted');--> statement-breakpoint
ALTER TABLE "labs" ALTER COLUMN "status" SET DATA TYPE "public"."lab_status" USING "status"::"public"."lab_status";--> statement-breakpoint
ALTER TABLE "labs" ALTER COLUMN "status" SET DEFAULT 'draft';
