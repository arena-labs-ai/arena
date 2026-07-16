-- Backfill the pre-feature backlog: instances already running when auto-spindown
-- shipped have expires_at = NULL (exempt). Give them a grace window so the backlog
-- gets reaped without anything dying on the first poll. now()+grace (not
-- created_at+hours), and role isn't stored, so this is a blanket rule for both kinds.
UPDATE "lab_instances" SET "expires_at" = now() + interval '6 hours' WHERE "status" = 'running' AND "expires_at" IS NULL;
