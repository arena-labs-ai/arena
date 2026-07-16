CREATE TYPE "public"."lab_status" AS ENUM('draft', 'building', 'verifying', 'ready', 'failed', 'running', 'stopped', 'deleted');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "labs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_sub" text NOT NULL,
	"owner_email" text NOT NULL,
	"name" text NOT NULL,
	"config" jsonb NOT NULL,
	"status" "lab_status" DEFAULT 'draft' NOT NULL,
	"image_uri" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"stopped_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "labs_owner_sub_idx" ON "labs" ("owner_sub");
