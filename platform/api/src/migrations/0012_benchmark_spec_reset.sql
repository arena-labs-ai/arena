-- Reset all labs: the `config` JSONB shape changed from the flat WizardConfig to
-- the 4-axis BenchmarkSpec (exploits / defense / identity / scale / techStack /
-- flavor). The shapes are incompatible and the flat enum can't be losslessly
-- mapped to the capability tree, so clear the disposable early-stage lab data
-- rather than migrate it. FK constraints cascade (lab_instances ON DELETE
-- CASCADE; report_scores.lab_id ON DELETE CASCADE); we delete dependents first
-- in explicit order so scoring submissions for the reset labs go too.
DELETE FROM "report_scores";
--> statement-breakpoint
DELETE FROM "lab_instances";
--> statement-breakpoint
DELETE FROM "labs";
