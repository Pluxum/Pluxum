CREATE SCHEMA IF NOT EXISTS "plugin_collections";
--> statement-breakpoint
CREATE TABLE "plugin_collections"."collection_follows" (
	"collection_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_follows_collection_id_user_id_pk" PRIMARY KEY("collection_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "plugin_collections"."collection_items" (
	"collection_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_items_collection_id_thread_id_pk" PRIMARY KEY("collection_id","thread_id")
);
--> statement-breakpoint
CREATE TABLE "plugin_collections"."collections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"public" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "collection_follows_user_idx" ON "plugin_collections"."collection_follows" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "collection_items_added_idx" ON "plugin_collections"."collection_items" USING btree ("collection_id","added_at");--> statement-breakpoint
CREATE INDEX "collection_items_thread_idx" ON "plugin_collections"."collection_items" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "collections_owner_idx" ON "plugin_collections"."collections" USING btree ("owner_id","created_at");