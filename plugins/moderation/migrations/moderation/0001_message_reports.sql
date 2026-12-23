ALTER TABLE "plugin_moderation"."reports" ALTER COLUMN "thread_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "plugin_moderation"."reports" ADD COLUMN IF NOT EXISTS "target_excerpt" text;
