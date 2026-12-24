ALTER TABLE "events" ADD COLUMN "quiet" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "sites" ADD COLUMN "stage" text DEFAULT 'live' NOT NULL;