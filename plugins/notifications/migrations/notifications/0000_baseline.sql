CREATE SCHEMA IF NOT EXISTS "plugin_notifications";
--> statement-breakpoint
CREATE TABLE "plugin_notifications"."notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recipient_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"body" text,
	"path" text,
	"thread_id" uuid,
	"post_id" uuid,
	"actor_id" uuid,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"title_key" text,
	"title_params" jsonb
);
--> statement-breakpoint
CREATE INDEX "notifications_recipient_created_idx" ON "plugin_notifications"."notifications" USING btree ("recipient_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_recipient_read_idx" ON "plugin_notifications"."notifications" USING btree ("recipient_id","read_at");