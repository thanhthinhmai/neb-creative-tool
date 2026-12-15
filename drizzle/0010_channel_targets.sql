CREATE TABLE "channel_managers" (
	"channel_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_managers_channel_id_user_id_pk" PRIMARY KEY("channel_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "video_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"run_id" uuid,
	"project_id" uuid,
	"caption" text,
	"hashtags" text,
	"planned_at" timestamp with time zone,
	"status" text DEFAULT 'planned' NOT NULL,
	"channel_video_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channel_managers" ADD CONSTRAINT "channel_managers_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_managers" ADD CONSTRAINT "channel_managers_user_id_app_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_targets" ADD CONSTRAINT "video_targets_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_targets" ADD CONSTRAINT "video_targets_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_targets" ADD CONSTRAINT "video_targets_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_targets" ADD CONSTRAINT "video_targets_project_id_social_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."social_projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "video_targets" ADD CONSTRAINT "video_targets_channel_video_id_channel_videos_id_fk" FOREIGN KEY ("channel_video_id") REFERENCES "public"."channel_videos"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "channel_managers_user_idx" ON "channel_managers" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "video_targets_run_channel_uidx" ON "video_targets" USING btree ("run_id","channel_id") WHERE run_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "video_targets_project_channel_uidx" ON "video_targets" USING btree ("project_id","channel_id") WHERE project_id is not null;--> statement-breakpoint
CREATE INDEX "video_targets_channel_idx" ON "video_targets" USING btree ("channel_id","status");--> statement-breakpoint
CREATE INDEX "video_targets_brand_planned_idx" ON "video_targets" USING btree ("brand_id","planned_at");--> statement-breakpoint
-- Posts already linked to an app video on one of our channels (Mark as published, before tags existed) become published tags.
INSERT INTO "video_targets" ("brand_id", "channel_id", "run_id", "status", "channel_video_id", "created_at", "updated_at")
SELECT DISTINCT ON (cv."run_id", cv."channel_id") c."brand_id", cv."channel_id", cv."run_id", 'published', cv."id", cv."first_seen_at", now()
FROM "channel_videos" cv JOIN "channels" c ON c."id" = cv."channel_id"
WHERE cv."run_id" IS NOT NULL AND c."kind" = 'own'
ORDER BY cv."run_id", cv."channel_id", cv."first_seen_at" DESC;
