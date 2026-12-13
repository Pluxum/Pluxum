CREATE SCHEMA IF NOT EXISTS "plugin_digest";
--> statement-breakpoint
CREATE TABLE "plugin_digest"."digest_state" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"away_since" timestamp with time zone,
	"dismissed_at" timestamp with time zone,
	"weekly_enabled" boolean DEFAULT true NOT NULL,
	"last_emailed_at" timestamp with time zone
);
