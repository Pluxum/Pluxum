DROP TABLE IF EXISTS "plugin_activitypub"."ap_objects";
--> statement-breakpoint
ALTER TABLE "plugin_activitypub"."ap_deliveries" ADD COLUMN IF NOT EXISTS "user_id" uuid;
--> statement-breakpoint
ALTER TABLE "plugin_activitypub"."ap_deliveries" ADD COLUMN IF NOT EXISTS "key_id" text;
--> statement-breakpoint
ALTER TABLE "plugin_activitypub"."ap_deliveries" ADD COLUMN IF NOT EXISTS "next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ap_deliveries_due_idx" ON "plugin_activitypub"."ap_deliveries" USING btree ("status", "next_attempt_at");
