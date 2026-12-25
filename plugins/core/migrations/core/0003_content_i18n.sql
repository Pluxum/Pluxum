ALTER TABLE "plugin_core"."categories" ADD COLUMN "i18n" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "plugin_core"."roles" ADD COLUMN "i18n" jsonb DEFAULT '{}'::jsonb NOT NULL;
--> statement-breakpoint
UPDATE "plugin_core"."categories"
SET "i18n" = '{"en":{"name":"Notes","description":"Short untitled posts."}}'::jsonb
WHERE "slug" = 'stream' AND "i18n" = '{}'::jsonb;
