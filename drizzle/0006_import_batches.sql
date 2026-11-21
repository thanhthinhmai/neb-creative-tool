ALTER TABLE "video_batches" ALTER COLUMN "template_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "video_batches" ADD COLUMN "kind" text DEFAULT 'template' NOT NULL;