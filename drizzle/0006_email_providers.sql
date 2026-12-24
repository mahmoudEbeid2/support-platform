ALTER TABLE "notifications" ADD COLUMN "provider" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "failures" jsonb;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "only_provider" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "trying" text;