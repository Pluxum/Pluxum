-- A row made by a sent mail or a changed setting says nothing about when the member was last here.
ALTER TABLE "plugin_digest"."digest_state" ALTER COLUMN "last_seen_at" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "plugin_digest"."digest_state" ALTER COLUMN "last_seen_at" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "plugin_digest"."digest_state" ADD COLUMN "returned_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "plugin_digest"."digest_state" ADD COLUMN "last_recap_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "plugin_digest"."digest_state" ADD COLUMN "unanswered_emails" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
-- Cards opened under the old rules have no end, so they would never go away by themselves.
UPDATE "plugin_digest"."digest_state" SET "away_since" = NULL;
