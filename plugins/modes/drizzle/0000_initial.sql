CREATE TABLE "anonymous_aliases" (
	"thread_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"alias_number" integer NOT NULL,
	"codename" text NOT NULL,
	CONSTRAINT "anonymous_aliases_thread_id_user_id_pk" PRIMARY KEY("thread_id","user_id"),
	CONSTRAINT "anonymous_aliases_thread_num_uidx" UNIQUE("thread_id","alias_number")
);
--> statement-breakpoint
CREATE TABLE "anonymous_threads" (
	"thread_id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "capsule_subscribers" (
	"post_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capsule_subscribers_post_id_user_id_pk" PRIMARY KEY("post_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "live_threads" (
	"thread_id" uuid PRIMARY KEY NOT NULL,
	"started_by" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"recap_post_id" uuid
);
--> statement-breakpoint
CREATE TABLE "poll_options" (
	"thread_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "poll_options_thread_id_position_pk" PRIMARY KEY("thread_id","position")
);
--> statement-breakpoint
CREATE TABLE "poll_votes" (
	"thread_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"voted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "poll_votes_thread_id_user_id_position_pk" PRIMARY KEY("thread_id","user_id","position")
);
--> statement-breakpoint
CREATE TABLE "polls" (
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
CREATE TABLE "scheduled_posts" (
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
CREATE TABLE "time_capsules" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"thread_id" uuid NOT NULL,
	"author_id" uuid NOT NULL,
	"sealed_body" text NOT NULL,
	"unlock_at" timestamp with time zone NOT NULL,
	"unlocked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wiki_posts" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"thread_id" uuid NOT NULL,
	"enabled_by" uuid NOT NULL,
	"enabled_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wiki_posts_thread_id_unique" UNIQUE("thread_id")
);
--> statement-breakpoint
CREATE INDEX "poll_votes_option_idx" ON "poll_votes" USING btree ("thread_id","position","voted_at");--> statement-breakpoint
CREATE INDEX "poll_votes_user_idx" ON "poll_votes" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "scheduled_posts_due_idx" ON "scheduled_posts" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE INDEX "scheduled_posts_author_idx" ON "scheduled_posts" USING btree ("author_id","scheduled_at");--> statement-breakpoint
CREATE INDEX "time_capsules_unlock_idx" ON "time_capsules" USING btree ("unlocked_at","unlock_at");--> statement-breakpoint
CREATE INDEX "time_capsules_thread_idx" ON "time_capsules" USING btree ("thread_id");
--> statement-breakpoint
-- Rows of the plugins this one replaced (Pluxum Polls, Wiki, Live, Schedule, Anonymous) are copied
-- out of their schemas, which stay until removed by hand.
DO $$ DECLARE source record; old_schema text; BEGIN
  IF to_regclass('pluxel_system.database_instances') IS NULL THEN RETURN; END IF;
  FOR source IN SELECT * FROM (VALUES
    ('package:@pluxum/polls::ForumPollsPlugin','polls','thread_id, post_id, author_id, question, multiple, public_voters, closes_at, created_at'),
    ('package:@pluxum/polls::ForumPollsPlugin','poll_options','thread_id, position, text'),
    ('package:@pluxum/polls::ForumPollsPlugin','poll_votes','thread_id, user_id, position, voted_at'),
    ('package:@pluxum/wiki::ForumWikiPlugin','wiki_posts','post_id, thread_id, enabled_by, enabled_at'),
    ('package:@pluxum/live::ForumLivePlugin','live_threads','thread_id, started_by, started_at, ended_at, recap_post_id'),
    ('package:@pluxum/schedule::ForumSchedulePlugin','scheduled_posts','id, author_id, anonymous, kind, category_id, thread_id, title, body, scheduled_at, claimed_at, published_at, published_thread_id, published_post_id, status, error, created_at'),
    ('package:@pluxum/schedule::ForumSchedulePlugin','time_capsules','post_id, thread_id, author_id, sealed_body, unlock_at, unlocked_at, created_at'),
    ('package:@pluxum/schedule::ForumSchedulePlugin','capsule_subscribers','post_id, user_id, created_at'),
    ('package:@pluxum/anonymous::ForumAnonymousPlugin','anonymous_threads','thread_id, created_at'),
    ('package:@pluxum/anonymous::ForumAnonymousPlugin','anonymous_aliases','thread_id, user_id, alias_number, codename')
  ) AS t(owner, tbl, cols) LOOP
    SELECT physical_schema INTO old_schema FROM pluxel_system.database_instances
      WHERE owner_id = source.owner AND state = 'active' ORDER BY activated_at DESC NULLS LAST LIMIT 1;
    IF old_schema IS NOT NULL AND to_regclass(format('%I.%I', old_schema, source.tbl)) IS NOT NULL THEN
      EXECUTE format('INSERT INTO %I.%I (%s) SELECT %s FROM %I.%I ON CONFLICT DO NOTHING',
        current_schema(), source.tbl, source.cols, source.cols, old_schema, source.tbl);
    END IF;
  END LOOP;
END $$;
