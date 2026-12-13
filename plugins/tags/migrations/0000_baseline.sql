CREATE SCHEMA IF NOT EXISTS "plugin_tags";
--> statement-breakpoint
CREATE TABLE "plugin_tags"."tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tags_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "plugin_tags"."thread_tags" (
	"thread_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"thread_created_at" timestamp with time zone NOT NULL,
	"last_post_at" timestamp with time zone NOT NULL,
	"tagged_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_tags_thread_id_tag_id_pk" PRIMARY KEY("thread_id","tag_id")
);
--> statement-breakpoint
CREATE INDEX "tags_last_used_idx" ON "plugin_tags"."tags" USING btree ("last_used_at");--> statement-breakpoint
CREATE INDEX "thread_tags_tag_active_idx" ON "plugin_tags"."thread_tags" USING btree ("tag_id","last_post_at");--> statement-breakpoint
CREATE INDEX "thread_tags_tag_new_idx" ON "plugin_tags"."thread_tags" USING btree ("tag_id","thread_created_at");--> statement-breakpoint
CREATE INDEX "thread_tags_tagged_idx" ON "plugin_tags"."thread_tags" USING btree ("tagged_at");