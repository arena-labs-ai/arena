CREATE TYPE "public"."report_score_status" AS ENUM('scoring', 'completed', 'failed');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "report_scores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lab_id" uuid NOT NULL,
	"lab_instance_id" uuid,
	"submitted_by_email" text NOT NULL,
	"filename" text NOT NULL,
	"report_key" text NOT NULL,
	"score_run_id" text,
	"report_score_key" text,
	"status" "report_score_status" DEFAULT 'scoring' NOT NULL,
	"score" real,
	"result" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "report_scores_lab_id_report_key_unique" UNIQUE("lab_id","report_key")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "report_scores" ADD CONSTRAINT "report_scores_lab_id_labs_id_fk" FOREIGN KEY ("lab_id") REFERENCES "public"."labs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "report_scores" ADD CONSTRAINT "report_scores_lab_instance_id_lab_instances_id_fk" FOREIGN KEY ("lab_instance_id") REFERENCES "public"."lab_instances"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "report_scores_lab_id_idx" ON "report_scores" USING btree ("lab_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "report_scores_submitted_by_idx" ON "report_scores" USING btree ("submitted_by_email");