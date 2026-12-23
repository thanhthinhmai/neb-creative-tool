ALTER TABLE "trend_looks" ADD COLUMN "watched" text;--> statement-breakpoint
ALTER TABLE "trend_looks" ADD COLUMN "why" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "trend_looks" ADD COLUMN "watched_at" timestamp with time zone;