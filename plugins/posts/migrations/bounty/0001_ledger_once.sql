-- One ledger entry per reason, subject and actor, so a repeated action pays once. Rows written
-- before this have no actor; NULLs never collide, so there is nothing to remove first.
ALTER TABLE "plugin_bounty"."point_ledger" ADD COLUMN IF NOT EXISTS "actor_id" uuid;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "point_ledger_once_idx" ON "plugin_bounty"."point_ledger" USING btree ("reason","ref_id","actor_id");
