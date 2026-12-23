ALTER TABLE "plugin_agents"."access_tokens" ADD COLUMN IF NOT EXISTS "expires_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "plugin_agents"."bot_accounts" ADD COLUMN IF NOT EXISTS "disabled_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "plugin_agents"."webhooks" ADD COLUMN IF NOT EXISTS "consecutive_failures" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "plugin_agents"."webhooks" ADD COLUMN IF NOT EXISTS "last_error" text;
