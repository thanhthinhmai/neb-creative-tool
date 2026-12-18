CREATE TABLE "trend_hides" (
	"brand_id" uuid NOT NULL,
	"url" text NOT NULL,
	"hidden_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trend_hides_brand_id_url_pk" PRIMARY KEY("brand_id","url")
);
--> statement-breakpoint
CREATE TABLE "trend_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"term" text NOT NULL,
	"platforms" text[] DEFAULT '{}' NOT NULL,
	"last_scan_at" timestamp with time zone,
	"last_scan_error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trend_videos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"term_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"platform_id" text NOT NULL,
	"url" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"handle" text DEFAULT '' NOT NULL,
	"author_url" text,
	"author_followers" bigint,
	"duration_s" real,
	"published_at" timestamp with time zone,
	"thumbnail_url" text,
	"views" bigint,
	"likes" bigint,
	"comments" bigint,
	"sound_id" text,
	"sound_title" text,
	"score" real,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "trend_hides" ADD CONSTRAINT "trend_hides_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trend_terms" ADD CONSTRAINT "trend_terms_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trend_videos" ADD CONSTRAINT "trend_videos_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trend_videos" ADD CONSTRAINT "trend_videos_term_id_trend_terms_id_fk" FOREIGN KEY ("term_id") REFERENCES "public"."trend_terms"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "trend_terms_brand_term_uidx" ON "trend_terms" USING btree ("brand_id","term");--> statement-breakpoint
CREATE UNIQUE INDEX "trend_videos_brand_platform_uidx" ON "trend_videos" USING btree ("brand_id","platform","platform_id");--> statement-breakpoint
CREATE INDEX "trend_videos_term_idx" ON "trend_videos" USING btree ("term_id");