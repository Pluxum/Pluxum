CREATE SCHEMA IF NOT EXISTS "plugin_posts";
--> statement-breakpoint
CREATE TABLE "plugin_posts"."drafts" (
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"body" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drafts_user_id_key_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
CREATE TABLE "plugin_posts"."reactions" (
	"post_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reactions_post_id_user_id_kind_pk" PRIMARY KEY("post_id","user_id","kind")
);
--> statement-breakpoint
CREATE TABLE "plugin_posts"."reader_baselines" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"since" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugin_posts"."revivals" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"thread_id" uuid NOT NULL,
	"dormant_days" integer NOT NULL,
	"revived_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugin_posts"."solutions" (
	"thread_id" uuid PRIMARY KEY NOT NULL,
	"post_id" uuid NOT NULL,
	"post_number" integer NOT NULL,
	"answer_author_id" uuid NOT NULL,
	"excerpt" text NOT NULL,
	"accepted_by" uuid NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugin_posts"."thread_reads" (
	"user_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_reads_user_id_thread_id_pk" PRIMARY KEY("user_id","thread_id")
);
--> statement-breakpoint
CREATE INDEX "drafts_user_updated_idx" ON "plugin_posts"."drafts" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "revivals_thread_idx" ON "plugin_posts"."revivals" USING btree ("thread_id","revived_at");--> statement-breakpoint
CREATE INDEX "solutions_post_idx" ON "plugin_posts"."solutions" USING btree ("post_id");
