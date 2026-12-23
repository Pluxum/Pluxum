ALTER TABLE "scheduled_posts" ADD COLUMN IF NOT EXISTS "next_attempt_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "time_capsules" ADD COLUMN IF NOT EXISTS "attempts" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "time_capsules" ADD COLUMN IF NOT EXISTS "next_attempt_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "time_capsules" ADD COLUMN IF NOT EXISTS "failed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "time_capsules" ADD COLUMN IF NOT EXISTS "error" text;
--> statement-breakpoint
ALTER TABLE "anonymous_threads" ADD COLUMN IF NOT EXISTS "next_alias" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
UPDATE "anonymous_threads" AS t SET "next_alias" = a."top" + 1
FROM (
	SELECT "thread_id", max("alias_number") AS "top" FROM "anonymous_aliases" GROUP BY "thread_id"
) AS a
WHERE a."thread_id" = t."thread_id";
