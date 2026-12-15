CREATE TABLE "channel_notices" (
	"key" text PRIMARY KEY NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "post_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_video_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"target_id" uuid,
	"score" real NOT NULL,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "post_suggestions" ADD CONSTRAINT "post_suggestions_channel_video_id_channel_videos_id_fk" FOREIGN KEY ("channel_video_id") REFERENCES "public"."channel_videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_suggestions" ADD CONSTRAINT "post_suggestions_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_suggestions" ADD CONSTRAINT "post_suggestions_target_id_video_targets_id_fk" FOREIGN KEY ("target_id") REFERENCES "public"."video_targets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "post_suggestions_video_run_uidx" ON "post_suggestions" USING btree ("channel_video_id","run_id");--> statement-breakpoint
CREATE INDEX "post_suggestions_run_idx" ON "post_suggestions" USING btree ("run_id");