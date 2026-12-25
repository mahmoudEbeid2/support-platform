CREATE TABLE "vault_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"item_type" text NOT NULL,
	"item_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"pin_hash" text,
	"pin_tries" integer DEFAULT 0 NOT NULL,
	"created_by" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"opened_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vault_shares_tokenHash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD COLUMN "quota_used_mb" double precision;--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD COLUMN "quota_limit_mb" double precision;--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD COLUMN "quota_source" text;--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD COLUMN "quota_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD COLUMN "quota_error" text;--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD COLUMN "quota_level" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "vault_accounts" ADD COLUMN "cpanel_url" text;--> statement-breakpoint
ALTER TABLE "vault_accounts" ADD COLUMN "cpanel_user" text;--> statement-breakpoint
ALTER TABLE "vault_accounts" ADD COLUMN "api_token_enc" text;--> statement-breakpoint
ALTER TABLE "vault_shares" ADD CONSTRAINT "vault_shares_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_shares" ADD CONSTRAINT "vault_shares_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vault_shares_item_id_index" ON "vault_shares" USING btree ("item_id");