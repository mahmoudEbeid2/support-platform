CREATE TABLE "mail_listings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"target" text NOT NULL,
	"lists" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_listings_workspaceId_kind_target_unique" UNIQUE("workspace_id","kind","target")
);
--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD COLUMN "spam_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD COLUMN "spam_check" jsonb;--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD COLUMN "spam_test_state" text;--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD COLUMN "spam_test_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD COLUMN "spam_test" jsonb;--> statement-breakpoint
ALTER TABLE "mail_listings" ADD CONSTRAINT "mail_listings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;