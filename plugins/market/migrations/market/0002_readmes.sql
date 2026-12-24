CREATE TABLE IF NOT EXISTS "plugin_market"."readmes" (
	"package" text NOT NULL,
	"version" text NOT NULL,
	"source" text NOT NULL,
	"directory" text NOT NULL,
	CONSTRAINT "readmes_package_version_pk" PRIMARY KEY("package","version")
);
