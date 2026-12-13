CREATE SCHEMA IF NOT EXISTS "plugin_modes";
--> statement-breakpoint
CREATE TABLE "plugin_modes"."anonymous_aliases" (
	"thread_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"alias_number" integer NOT NULL,
	"codename" text NOT NULL,
	CONSTRAINT "anonymous_aliases_thread_id_user_id_pk" PRIMARY KEY("thread_id","user_id"),
	CONSTRAINT "anonymous_aliases_thread_num_uidx" UNIQUE("thread_id","alias_number")
);
--> statement-breakpoint
CREATE TABLE "plugin_modes"."anonymous_threads" (
	"thread_id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugin_modes"."capsule_subscribers" (
	"post_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capsule_subscribers_post_id_user_id_pk" PRIMARY KEY("post_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "plugin_modes"."live_threads" (
	"thread_id" uuid PRIMARY KEY NOT NULL,
	"started_by" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"recap_post_id" uuid
);
--> statement-breakpoint
CREATE TABLE "plugin_modes"."poll_options" (
	"thread_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "poll_options_thread_id_position_pk" PRIMARY KEY("thread_id","position")
);
--> statement-breakpoint
CREATE TABLE "plugin_modes"."poll_votes" (
	"thread_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"voted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "poll_votes_thread_id_user_id_position_pk" PRIMARY KEY("thread_id","user_id","position")
);
--> statement-breakpoint
CREATE TABLE "plugin_modes"."polls" (
	"thread_id" uuid PRIMARY KEY NOT NULL,
	"post_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"question" text DEFAULT '' NOT NULL,
	"multiple" boolean DEFAULT false NOT NULL,
	"public_voters" boolean DEFAULT false NOT NULL,
	"closes_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "polls_post_id_unique" UNIQUE("post_id")
);
--> statement-breakpoint
CREATE TABLE "plugin_modes"."scheduled_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"author_id" uuid NOT NULL,
	"anonymous" boolean DEFAULT false NOT NULL,
	"kind" text NOT NULL,
	"category_id" uuid,
	"thread_id" uuid,
	"title" text,
	"body" text NOT NULL,
	"scheduled_at" timestamp with time zone NOT NULL,
	"claimed_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"published_thread_id" uuid,
	"published_post_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugin_modes"."time_capsules" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"thread_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"sealed_body" text NOT NULL,
	"unlock_at" timestamp with time zone NOT NULL,
	"unlocked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugin_modes"."wiki_posts" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"thread_id" uuid NOT NULL,
	"enabled_by" uuid NOT NULL,
	"enabled_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wiki_posts_thread_id_unique" UNIQUE("thread_id")
);
--> statement-breakpoint
CREATE INDEX "poll_votes_option_idx" ON "plugin_modes"."poll_votes" USING btree ("thread_id","position","voted_at");--> statement-breakpoint
CREATE INDEX "poll_votes_user_idx" ON "plugin_modes"."poll_votes" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "scheduled_posts_due_idx" ON "plugin_modes"."scheduled_posts" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE INDEX "scheduled_posts_author_idx" ON "plugin_modes"."scheduled_posts" USING btree ("author_id","scheduled_at");--> statement-breakpoint
CREATE INDEX "time_capsules_unlock_idx" ON "plugin_modes"."time_capsules" USING btree ("unlocked_at","unlock_at");--> statement-breakpoint
CREATE INDEX "time_capsules_thread_idx" ON "plugin_modes"."time_capsules" USING btree ("thread_id");