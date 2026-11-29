CREATE TABLE "role_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"role_id" text NOT NULL,
	"node" text NOT NULL,
	"category_id" uuid,
	"value" boolean NOT NULL,
	CONSTRAINT "role_grants_key" UNIQUE NULLS NOT DISTINCT("role_id","node","category_id")
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"weight" integer NOT NULL,
	"parents" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"color" text,
	"badge" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "roles_weight_unique" UNIQUE("weight")
);
--> statement-breakpoint
CREATE TABLE "user_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"node" text NOT NULL,
	"category_id" uuid,
	"value" boolean NOT NULL,
	"expires_at" timestamp with time zone,
	CONSTRAINT "user_grants_key" UNIQUE NULLS NOT DISTINCT("user_id","node","category_id")
);
--> statement-breakpoint
ALTER TABLE "user_roles" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
INSERT INTO "roles" ("id", "name", "weight", "parents", "badge") VALUES
	('guest', '游客', 0, '[]'::jsonb, false),
	('member', '成员', 100, '["guest"]'::jsonb, false),
	('moderator', '版主', 500, '["member"]'::jsonb, true),
	('admin', '管理员', 1000, '["moderator"]'::jsonb, true);--> statement-breakpoint
DELETE FROM "user_roles" WHERE "role" NOT IN ('moderator', 'admin');--> statement-breakpoint
ALTER TABLE "role_grants" ADD CONSTRAINT "role_grants_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_grants" ADD CONSTRAINT "role_grants_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_grants" ADD CONSTRAINT "user_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_grants" ADD CONSTRAINT "user_grants_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_role_roles_id_fk" FOREIGN KEY ("role") REFERENCES "roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
INSERT INTO "role_grants" ("role_id", "node", "category_id", "value")
SELECT r."id", g."node", c."id", false
FROM "categories" c
CROSS JOIN (VALUES ('category.view', 0), ('thread.create', 1), ('post.create', 2)) AS g("node", "kind")
JOIN (VALUES ('guest', 0), ('member', 1), ('moderator', 2), ('admin', 3)) AS r("id", "rank")
	ON r."rank" < (
		SELECT CASE t."role" WHEN 'guest' THEN 0 WHEN 'member' THEN 1 WHEN 'moderator' THEN 2 ELSE 3 END
		FROM (VALUES (0, c."view_role"), (1, c."post_role"), (2, c."reply_role")) AS t("kind", "role")
		WHERE t."kind" = g."kind"
	)
	AND NOT (g."kind" > 0 AND r."id" = 'guest');--> statement-breakpoint
ALTER TABLE "categories" DROP COLUMN "view_role";--> statement-breakpoint
ALTER TABLE "categories" DROP COLUMN "post_role";--> statement-breakpoint
ALTER TABLE "categories" DROP COLUMN "reply_role";