CREATE SCHEMA IF NOT EXISTS "plugin_forks";
--> statement-breakpoint
CREATE TABLE "plugin_forks"."forks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_thread_id" uuid NOT NULL,
	"source_post_id" uuid NOT NULL,
	"source_post_number" integer NOT NULL,
	"source_category_id" uuid NOT NULL,
	"target_thread_id" uuid NOT NULL,
	"target_category_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "forks_target_thread_id_unique" UNIQUE("target_thread_id")
);
--> statement-breakpoint
CREATE INDEX "forks_source_post_idx" ON "plugin_forks"."forks" USING btree ("source_post_id");--> statement-breakpoint
CREATE INDEX "forks_source_thread_idx" ON "plugin_forks"."forks" USING btree ("source_thread_id");