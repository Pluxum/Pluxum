CREATE SCHEMA IF NOT EXISTS "plugin_market";
--> statement-breakpoint
CREATE TABLE "plugin_market"."packages" (
	"name" text PRIMARY KEY NOT NULL,
	"plugin_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"repository_url" text NOT NULL,
	"repository_id" text NOT NULL,
	"owner_id" text NOT NULL,
	"registered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"watch_from" timestamp with time zone NOT NULL,
	"etag" text,
	"polled_at" timestamp with time zone,
	"poll_error" text
);
--> statement-breakpoint
CREATE TABLE "plugin_market"."versions" (
	"package" text NOT NULL,
	"version" text NOT NULL,
	"status" text NOT NULL,
	"integrity" text NOT NULL,
	"publisher" text,
	"published_at" timestamp with time zone,
	"repository_url" text,
	"repository_id" text,
	"owner_id" text,
	"title" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"category" text,
	"engine" text,
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"has_browser_code" boolean DEFAULT false NOT NULL,
	"total_bytes" integer DEFAULT 0 NOT NULL,
	"deprecated" text,
	"findings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"accepted_vulns" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reviewed" boolean DEFAULT false NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"vulns_checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "versions_package_version_pk" PRIMARY KEY("package","version")
);
--> statement-breakpoint
CREATE TABLE "plugin_market"."advisories" (
	"number" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"package" text NOT NULL,
	"versions" text NOT NULL,
	"level" text NOT NULL,
	"reason" jsonb NOT NULL,
	"fixed_in" text,
	"replacement" text,
	"url" text,
	"source" text,
	"created_by" uuid,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_by" uuid
);
--> statement-breakpoint
CREATE TABLE "plugin_market"."reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"package" text NOT NULL,
	"reporter_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid
);
--> statement-breakpoint
CREATE TABLE "plugin_market"."safety_list" (
	"id" integer PRIMARY KEY NOT NULL,
	"sequence" bigint NOT NULL,
	"content_hash" text NOT NULL,
	"jws" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "packages_plugin_id_idx" ON "plugin_market"."packages" USING btree ("plugin_id");--> statement-breakpoint
CREATE INDEX "packages_polled_at_idx" ON "plugin_market"."packages" USING btree ("polled_at");--> statement-breakpoint
CREATE INDEX "versions_status_idx" ON "plugin_market"."versions" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "advisories_source_idx" ON "plugin_market"."advisories" USING btree ("package","versions","source");--> statement-breakpoint
CREATE INDEX "advisories_package_idx" ON "plugin_market"."advisories" USING btree ("package");--> statement-breakpoint
CREATE INDEX "reports_open_idx" ON "plugin_market"."reports" USING btree ("resolved_at","created_at");
