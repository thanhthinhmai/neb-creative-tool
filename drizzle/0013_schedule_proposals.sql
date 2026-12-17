CREATE TABLE "schedule_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"schedule_id" uuid NOT NULL,
	"brand_id" uuid NOT NULL,
	"channel_video_id" uuid,
	"url" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"handle" text DEFAULT '' NOT NULL,
	"platform" text NOT NULL,
	"score" real,
	"views" bigint,
	"thumbnail_url" text,
	"published_at" timestamp with time zone,
	"status" text DEFAULT 'open' NOT NULL,
	"batch_id" uuid,
	"decided_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "schedule_proposals" ADD CONSTRAINT "schedule_proposals_schedule_id_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."schedules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_proposals" ADD CONSTRAINT "schedule_proposals_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_proposals" ADD CONSTRAINT "schedule_proposals_channel_video_id_channel_videos_id_fk" FOREIGN KEY ("channel_video_id") REFERENCES "public"."channel_videos"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "schedule_proposals_schedule_url_uidx" ON "schedule_proposals" USING btree ("schedule_id","url");--> statement-breakpoint
CREATE INDEX "schedule_proposals_brand_status_idx" ON "schedule_proposals" USING btree ("brand_id","status");