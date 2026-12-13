CREATE SCHEMA IF NOT EXISTS "plugin_trust";
--> statement-breakpoint
CREATE TABLE "plugin_trust"."trust_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"level" integer DEFAULT 0 NOT NULL,
	"pinned_level" integer,
	"threads_entered" integer DEFAULT 0 NOT NULL,
	"read_seconds" integer DEFAULT 0 NOT NULL,
	"visit_days" integer DEFAULT 0 NOT NULL,
	"last_visit_day" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
