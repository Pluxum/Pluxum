CREATE SCHEMA IF NOT EXISTS "plugin_activitypub";
--> statement-breakpoint
CREATE TABLE "plugin_activitypub"."ap_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inbox_uri" text NOT NULL,
	"activity_json" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugin_activitypub"."ap_followers" (
	"user_id" uuid NOT NULL,
	"actor_uri" text NOT NULL,
	"inbox_uri" text NOT NULL,
	"shared_inbox_uri" text,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ap_followers_user_id_actor_uri_pk" PRIMARY KEY("user_id","actor_uri")
);
--> statement-breakpoint
CREATE TABLE "plugin_activitypub"."ap_following" (
	"user_id" uuid NOT NULL,
	"actor_uri" text NOT NULL,
	"inbox_uri" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"follow_id" text,
	CONSTRAINT "ap_following_user_id_actor_uri_pk" PRIMARY KEY("user_id","actor_uri")
);
--> statement-breakpoint
CREATE TABLE "plugin_activitypub"."ap_keys" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"public_key_pem" text NOT NULL,
	"private_key_pem" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugin_activitypub"."ap_objects" (
	"object_uri" text PRIMARY KEY NOT NULL,
	"post_id" uuid,
	"thread_id" uuid,
	"direction" text NOT NULL,
	"actor_uri" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ap_objects_post_idx" ON "plugin_activitypub"."ap_objects" USING btree ("post_id");