ALTER TABLE "conversations" ALTER COLUMN "model" SET DEFAULT 'claude-opus-5-5';--> statement-breakpoint
UPDATE "conversations" SET "model" = 'claude-opus-5-5' WHERE "model" = 'claude-opus-5';
