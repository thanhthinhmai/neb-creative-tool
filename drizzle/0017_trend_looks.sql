CREATE TABLE "trend_looks" (
	"brand_id" uuid NOT NULL,
	"url" text NOT NULL,
	"cover" text,
	"verdict" text NOT NULL,
	"product" text DEFAULT '' NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"format" text DEFAULT '' NOT NULL,
	"looked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trend_looks_brand_id_url_pk" PRIMARY KEY("brand_id","url")
);
--> statement-breakpoint
ALTER TABLE "trend_looks" ADD CONSTRAINT "trend_looks_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;