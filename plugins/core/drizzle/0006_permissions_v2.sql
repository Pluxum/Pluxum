ALTER TABLE "roles" DROP CONSTRAINT "roles_weight_unique";--> statement-breakpoint
ALTER TABLE "user_roles" DROP CONSTRAINT "user_roles_user_id_role_pk";--> statement-breakpoint
ALTER TABLE "user_roles" ADD COLUMN "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "user_roles" ADD COLUMN "category_id" uuid;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_roles_role_idx" ON "user_roles" USING btree ("role");--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_key" UNIQUE NULLS NOT DISTINCT("user_id","role","category_id");--> statement-breakpoint
UPDATE "roles" SET "parents" = '[]'::jsonb WHERE "id" IN ('guest', 'member', 'moderator');--> statement-breakpoint
UPDATE "roles" SET "parents" = '["moderator"]'::jsonb WHERE "id" = 'admin';--> statement-breakpoint
UPDATE "roles" SET "parents" = COALESCE(
	(SELECT jsonb_agg(p) FROM jsonb_array_elements_text("parents") AS p WHERE p NOT IN ('guest', 'member')),
	'[]'::jsonb
) WHERE "id" NOT IN ('guest', 'member', 'moderator', 'admin');--> statement-breakpoint
INSERT INTO "role_grants" ("role_id", "node", "category_id", "value")
SELECT 'admin', m."node", m."category_id", true
FROM "role_grants" m
JOIN "role_grants" mod ON mod."role_id" = 'moderator' AND mod."node" = m."node" AND mod."category_id" = m."category_id" AND mod."value" = false
WHERE m."role_id" = 'member' AND m."category_id" IS NOT NULL AND m."value" = false
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "role_grants" ("role_id", "node", "category_id", "value")
SELECT 'moderator', m."node", m."category_id", true
FROM "role_grants" m
WHERE m."role_id" = 'member' AND m."category_id" IS NOT NULL AND m."value" = false
	AND NOT EXISTS (
		SELECT 1 FROM "role_grants" x
		WHERE x."role_id" IN ('moderator', 'admin') AND x."node" = m."node" AND x."category_id" = m."category_id"
	)
ON CONFLICT DO NOTHING;--> statement-breakpoint
DELETE FROM "role_grants" mod
WHERE mod."role_id" = 'moderator' AND mod."category_id" IS NOT NULL AND mod."value" = false
	AND EXISTS (
		SELECT 1 FROM "role_grants" m
		WHERE m."role_id" = 'member' AND m."node" = mod."node" AND m."category_id" = mod."category_id" AND m."value" = false
	)
	AND EXISTS (
		SELECT 1 FROM "role_grants" a
		WHERE a."role_id" = 'admin' AND a."node" = mod."node" AND a."category_id" = mod."category_id" AND a."value" = true
	);