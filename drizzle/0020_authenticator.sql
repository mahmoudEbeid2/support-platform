CREATE TABLE "vault_totp" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"issuer" text DEFAULT '' NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"secret_enc" text NOT NULL,
	"algorithm" text DEFAULT 'sha1' NOT NULL,
	"digits" integer DEFAULT 6 NOT NULL,
	"period" integer DEFAULT 30 NOT NULL,
	"backup_codes_enc" text,
	"notify_owner_on_view" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vault_totp_accountId_unique" UNIQUE("account_id")
);
--> statement-breakpoint
ALTER TABLE "vault_totp" ADD CONSTRAINT "vault_totp_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_totp" ADD CONSTRAINT "vault_totp_account_id_vault_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."vault_accounts"("id") ON DELETE no action ON UPDATE no action;