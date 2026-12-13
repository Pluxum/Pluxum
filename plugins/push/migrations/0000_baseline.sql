CREATE SCHEMA IF NOT EXISTS "plugin_push";
--> statement-breakpoint
CREATE TABLE "plugin_push"."push_subscriptions" (
	"endpoint" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"locale" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "push_subscriptions_user_idx" ON "plugin_push"."push_subscriptions" USING btree ("user_id","created_at");