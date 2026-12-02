CREATE TABLE "anonymous_threads" (
	"thread_id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "anonymous_aliases" (
	"thread_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"alias_number" integer NOT NULL,
	"codename" text NOT NULL,
	CONSTRAINT "anonymous_aliases_thread_id_user_id_pk" PRIMARY KEY("thread_id","user_id"),
	CONSTRAINT "anonymous_aliases_thread_num_uidx" UNIQUE("thread_id","alias_number")
);