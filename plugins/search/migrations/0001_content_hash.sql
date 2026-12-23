ALTER TABLE "plugin_search"."search_documents" ADD COLUMN IF NOT EXISTS "content_hash" text DEFAULT '' NOT NULL;
