CREATE TABLE "edit_projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"brand_id" uuid NOT NULL,
	"name" text NOT NULL,
	"run_id" uuid,
	"conversation_id" uuid,
	"status" text DEFAULT 'processing' NOT NULL,
	"error" text,
	"state" jsonb,
	"history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"preview_url" text,
	"preview_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "edit_projects" ADD CONSTRAINT "edit_projects_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edit_projects" ADD CONSTRAINT "edit_projects_run_id_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "edit_projects" ADD CONSTRAINT "edit_projects_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "edit_projects_brand_idx" ON "edit_projects" USING btree ("brand_id","updated_at");