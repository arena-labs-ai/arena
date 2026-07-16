CREATE TYPE "public"."lab_instance_action" AS ENUM('apply', 'destroy');--> statement-breakpoint
CREATE TYPE "public"."lab_instance_kind" AS ENUM('validation', 'user');--> statement-breakpoint
CREATE TYPE "public"."lab_instance_status" AS ENUM('provisioning', 'running', 'destroying', 'destroyed', 'failed');--> statement-breakpoint
ALTER TABLE "labs" ADD COLUMN "pipeline_execution_arn" text;--> statement-breakpoint
ALTER TABLE "labs" ADD COLUMN "spawn_run_id" text;--> statement-breakpoint
ALTER TABLE "labs" ADD COLUMN "manifest" jsonb;--> statement-breakpoint
ALTER TABLE "labs" ADD COLUMN "last_build_error" text;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "lab_instances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lab_id" uuid NOT NULL,
	"kind" "lab_instance_kind" NOT NULL,
	"challenge_id" text NOT NULL,
	"terraform_run_id" text NOT NULL,
	"terraform_action" "lab_instance_action" NOT NULL,
	"status" "lab_instance_status" DEFAULT 'provisioning' NOT NULL,
	"instance_url" text,
	"credentials" jsonb,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"destroyed_at" timestamp with time zone
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "lab_instances" ADD CONSTRAINT "lab_instances_lab_id_labs_id_fk" FOREIGN KEY ("lab_id") REFERENCES "public"."labs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "lab_instances_lab_id_idx" ON "lab_instances" ("lab_id");
