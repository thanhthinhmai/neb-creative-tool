CREATE TABLE "sales_sources" (
	"item_id" uuid NOT NULL,
	"day" date NOT NULL,
	"source" text NOT NULL,
	"video" text DEFAULT '' NOT NULL,
	"orders" integer DEFAULT 0 NOT NULL,
	"firsts" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "sales_sources_item_id_day_source_video_pk" PRIMARY KEY("item_id","day","source","video")
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "photos" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "sales_sources" ADD CONSTRAINT "sales_sources_item_id_sales_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."sales_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sales_sources_video_idx" ON "sales_sources" USING btree ("video");