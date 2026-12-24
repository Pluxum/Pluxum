CREATE INDEX IF NOT EXISTS "posts_author_idx" ON "plugin_core"."posts" USING btree ("author_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "posts_created_idx" ON "plugin_core"."posts" USING btree ("created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "threads_author_idx" ON "plugin_core"."threads" USING btree ("author_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "threads_activity_idx" ON "plugin_core"."threads" USING btree ("category_id","last_post_at");
--> statement-breakpoint
ALTER TABLE "plugin_core"."categories" ADD COLUMN "default_anonymous" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "plugin_core"."post_revisions" ADD COLUMN "hidden_by" text;
