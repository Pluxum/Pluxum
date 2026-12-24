-- The version of a post a draft was written over; NULL for new writing and for drafts saved before this.
ALTER TABLE "plugin_posts"."drafts" ADD COLUMN IF NOT EXISTS "base" text;
