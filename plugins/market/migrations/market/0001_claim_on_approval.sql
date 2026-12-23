ALTER TABLE "plugin_market"."packages" ADD COLUMN IF NOT EXISTS "claimed" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE "plugin_market"."packages" p
SET "claimed" = true
WHERE p."status" = 'active'
  AND EXISTS (
    SELECT 1 FROM "plugin_market"."versions" v
    WHERE v."package" = p."name" AND v."status" = 'listed'
  );
--> statement-breakpoint
DROP INDEX IF EXISTS "plugin_market"."packages_plugin_id_idx";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "packages_plugin_id_idx"
  ON "plugin_market"."packages" USING btree ("plugin_id")
  WHERE "claimed" = true;
