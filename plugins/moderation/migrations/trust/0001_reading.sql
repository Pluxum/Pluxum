ALTER TABLE "plugin_trust"."trust_profiles" ADD COLUMN "last_heartbeat_at" timestamp with time zone;
--> statement-breakpoint
CREATE TABLE "plugin_trust"."read_threads" (
	"user_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	CONSTRAINT "read_threads_user_id_thread_id_pk" PRIMARY KEY("user_id","thread_id")
);
