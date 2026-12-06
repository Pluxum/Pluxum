CREATE TABLE "drafts" (
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"body" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drafts_user_id_key_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
CREATE TABLE "reactions" (
	"post_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reactions_post_id_user_id_kind_pk" PRIMARY KEY("post_id","user_id","kind")
);
--> statement-breakpoint
CREATE TABLE "reader_baselines" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"since" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "revivals" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"thread_id" uuid NOT NULL,
	"dormant_days" integer NOT NULL,
	"revived_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "solutions" (
	"thread_id" uuid PRIMARY KEY NOT NULL,
	"post_id" uuid NOT NULL,
	"post_number" integer NOT NULL,
	"answer_author_id" uuid NOT NULL,
	"excerpt" text NOT NULL,
	"accepted_by" uuid NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "thread_reads" (
	"user_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_reads_user_id_thread_id_pk" PRIMARY KEY("user_id","thread_id")
);
--> statement-breakpoint
CREATE INDEX "drafts_user_updated_idx" ON "drafts" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "revivals_thread_idx" ON "revivals" USING btree ("thread_id","revived_at");--> statement-breakpoint
CREATE INDEX "solutions_post_idx" ON "solutions" USING btree ("post_id");--> statement-breakpoint
-- Rows of the plugins this one replaced (Pluxum Reactions, Solved, Reads, Drafts and Revive), copied
-- from their schemas when those exist. A fresh install has none and copies nothing.
DO $$
DECLARE
	source record;
	old_schema text;
BEGIN
	IF to_regclass('pluxel_system.database_instances') IS NULL THEN
		RETURN;
	END IF;
	FOR source IN
		SELECT * FROM (VALUES
			('package:@pluxum/reactions::ForumReactionsPlugin', 'reactions', 'post_id, user_id, kind, created_at'),
			('package:@pluxum/solved::ForumSolvedPlugin', 'solutions', 'thread_id, post_id, post_number, answer_author_id, excerpt, accepted_by, accepted_at'),
			('package:@pluxum/reads::ForumReadsPlugin', 'thread_reads', 'user_id, thread_id, read_at'),
			('package:@pluxum/reads::ForumReadsPlugin', 'reader_baselines', 'user_id, since'),
			('package:@pluxum/drafts::ForumDraftsPlugin', 'drafts', 'user_id, key, body, updated_at'),
			('package:@pluxum/revive::ForumRevivePlugin', 'revivals', 'post_id, thread_id, dormant_days, revived_at')
		) AS t(owner, tbl, cols)
	LOOP
		SELECT physical_schema INTO old_schema
			FROM pluxel_system.database_instances
			WHERE owner_id = source.owner AND state = 'active'
			ORDER BY activated_at DESC NULLS LAST
			LIMIT 1;
		IF old_schema IS NOT NULL AND to_regclass(format('%I.%I', old_schema, source.tbl)) IS NOT NULL THEN
			EXECUTE format(
				'INSERT INTO %I.%I (%s) SELECT %s FROM %I.%I ON CONFLICT DO NOTHING',
				current_schema(), source.tbl, source.cols, source.cols, old_schema, source.tbl
			);
		END IF;
	END LOOP;
END $$;
