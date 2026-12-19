CREATE SCHEMA IF NOT EXISTS "plugin_mail";
--> statement-breakpoint
CREATE TABLE "plugin_mail"."mail_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locale" text
);
