CREATE SCHEMA IF NOT EXISTS "plugin_bounty";
--> statement-breakpoint
CREATE TABLE "plugin_bounty"."bounties" (
	"thread_id" uuid PRIMARY KEY NOT NULL,
	"sponsor_id" uuid NOT NULL,
	"amount" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"winner_user_id" uuid,
	"winner_post_id" uuid,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugin_bounty"."point_accounts" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"balance" integer DEFAULT 100 NOT NULL,
	"earned_total" integer DEFAULT 0 NOT NULL,
	"spent_total" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plugin_bounty"."point_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"delta" integer NOT NULL,
	"reason" text NOT NULL,
	"ref_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "bounties_status_exp_idx" ON "plugin_bounty"."bounties" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "point_ledger_user_idx" ON "plugin_bounty"."point_ledger" USING btree ("user_id","created_at");