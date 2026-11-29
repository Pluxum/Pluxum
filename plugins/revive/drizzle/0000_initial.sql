CREATE TABLE "revivals" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"thread_id" uuid NOT NULL,
	"dormant_days" integer NOT NULL,
	"revived_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "revivals_thread_idx" ON "revivals" USING btree ("thread_id","revived_at");