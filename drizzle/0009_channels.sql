CREATE TABLE "channel_video_stats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"video_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"views" bigint,
	"likes" bigint,
	"comments" bigint
);
--> statement-breakpoint
CREATE TABLE "channel_videos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_id" uuid NOT NULL,
	"platform_id" text NOT NULL,
	"url" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"duration_s" real,
	"published_at" timestamp with time zone,
	"thumbnail_url" text,
	"run_id" uuid,
	"views" bigint,
	"likes" bigint,
	"comments" bigint,
	"score" real,
	"outlier" boolean DEFAULT false NOT NULL,
	"source" text DEFAULT 'scan' NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"kind" text NOT NULL,
	"url" text NOT NULL,
	"handle" text NOT NULL,
	"name" text,
	"note" text,
	"follower_count" bigint,
	"median_views" bigint,
	"last_scan_at" timestamp with time zone,
	"last_scan_error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channel_video_stats" ADD CONSTRAINT "channel_video_stats_video_id_channel_videos_id_fk" FOREIGN KEY ("video_id") REFERENCES "public"."channel_videos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_videos" ADD CONSTRAINT "channel_videos_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_videos" ADD CONSTRAINT "channel_videos_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_video_stats_video_at_idx" ON "channel_video_stats" USING btree ("video_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_videos_channel_platform_uidx" ON "channel_videos" USING btree ("channel_id","platform_id");--> statement-breakpoint
CREATE INDEX "channel_videos_channel_idx" ON "channel_videos" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX "channel_videos_run_idx" ON "channel_videos" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "channels_brand_url_uidx" ON "channels" USING btree ("brand_id","url");--> statement-breakpoint
CREATE INDEX "channels_brand_idx" ON "channels" USING btree ("brand_id");