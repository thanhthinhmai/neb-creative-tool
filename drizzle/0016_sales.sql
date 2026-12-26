CREATE TABLE "sales_days" (
	"item_id" uuid NOT NULL,
	"day" date NOT NULL,
	"orders" integer DEFAULT 0 NOT NULL,
	"units" integer DEFAULT 0 NOT NULL,
	"refunded" integer DEFAULT 0 NOT NULL,
	"revenue" double precision DEFAULT 0 NOT NULL,
	CONSTRAINT "sales_days_item_id_day_pk" PRIMARY KEY("item_id","day")
);
--> statement-breakpoint
CREATE TABLE "sales_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"title" text NOT NULL,
	"link" text,
	"skus" text[] DEFAULT '{}' NOT NULL,
	"stock" integer,
	"sold_out" boolean DEFAULT false NOT NULL,
	"product_id" uuid,
	"linked_by_hand" boolean DEFAULT false NOT NULL,
	"hidden_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sales_shops" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"source" text NOT NULL,
	"shop" text NOT NULL,
	"currency" text,
	"first_day" date,
	"last_day" date,
	"synced_at" timestamp with time zone,
	"tried_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sales_days" ADD CONSTRAINT "sales_days_item_id_sales_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."sales_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_items" ADD CONSTRAINT "sales_items_shop_id_sales_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."sales_shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_items" ADD CONSTRAINT "sales_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_shops" ADD CONSTRAINT "sales_shops_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sales_items_shop_external_uidx" ON "sales_items" USING btree ("shop_id","external_id");--> statement-breakpoint
CREATE INDEX "sales_items_product_idx" ON "sales_items" USING btree ("product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_shops_brand_shop_uidx" ON "sales_shops" USING btree ("brand_id","source","shop");