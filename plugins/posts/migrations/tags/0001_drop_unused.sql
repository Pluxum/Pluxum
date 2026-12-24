-- Their indexes go with them.
ALTER TABLE "plugin_tags"."tags" DROP COLUMN IF EXISTS "last_used_at";
--> statement-breakpoint
ALTER TABLE "plugin_tags"."thread_tags" DROP COLUMN IF EXISTS "tagged_at";
