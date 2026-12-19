CREATE SCHEMA IF NOT EXISTS "plugin_quotes";
--> statement-breakpoint
CREATE TABLE "plugin_quotes"."quotes" (
	"source_post_id" uuid NOT NULL,
	"source_thread_id" uuid NOT NULL,
	"source_author_id" uuid NOT NULL,
	"target_thread_id" uuid NOT NULL,
	"target_post_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quotes_source_post_id_target_post_id_pk" PRIMARY KEY("source_post_id","target_post_id")
);
--> statement-breakpoint
CREATE INDEX "quotes_target_thread_idx" ON "plugin_quotes"."quotes" USING btree ("target_thread_id","created_at");--> statement-breakpoint
CREATE INDEX "quotes_target_post_idx" ON "plugin_quotes"."quotes" USING btree ("target_post_id");--> statement-breakpoint
CREATE INDEX "quotes_source_thread_idx" ON "plugin_quotes"."quotes" USING btree ("source_thread_id");