ALTER TABLE "site_mailboxes" ADD COLUMN "login_tested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD COLUMN "login_status" text;--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD COLUMN "login_error" text;--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD COLUMN "login_result" jsonb;--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD COLUMN "login_password" text;