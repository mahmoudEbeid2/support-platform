CREATE TABLE "vault_access" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"user_id" uuid,
	"team_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vault_access_accountId_userId_unique" UNIQUE("account_id","user_id"),
	CONSTRAINT "vault_access_accountId_teamId_unique" UNIQUE("account_id","team_id"),
	CONSTRAINT "vault_access_one" CHECK (num_nonnulls("vault_access"."user_id", "vault_access"."team_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "vault_account_sites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"site_id" uuid NOT NULL,
	"role" text NOT NULL,
	"linked_by" uuid,
	"confirmed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vault_account_sites_siteId_role_unique" UNIQUE("site_id","role")
);
--> statement-breakpoint
CREATE TABLE "vault_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"provider" text DEFAULT '' NOT NULL,
	"login_url" text,
	"username" text DEFAULT '' NOT NULL,
	"secret_enc" text,
	"notes_enc" text,
	"owner_id" uuid,
	"password_changed_at" timestamp with time zone,
	"access_status" text DEFAULT 'unknown' NOT NULL,
	"access_note" text DEFAULT '' NOT NULL,
	"is_critical" boolean DEFAULT false NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vault_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"item_type" text DEFAULT 'account' NOT NULL,
	"item_id" uuid NOT NULL,
	"item_name" text NOT NULL,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "vault_access" ADD CONSTRAINT "vault_access_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_access" ADD CONSTRAINT "vault_access_account_id_vault_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."vault_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_access" ADD CONSTRAINT "vault_access_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_access" ADD CONSTRAINT "vault_access_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_account_sites" ADD CONSTRAINT "vault_account_sites_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_account_sites" ADD CONSTRAINT "vault_account_sites_account_id_vault_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."vault_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_account_sites" ADD CONSTRAINT "vault_account_sites_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_account_sites" ADD CONSTRAINT "vault_account_sites_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_accounts" ADD CONSTRAINT "vault_accounts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_accounts" ADD CONSTRAINT "vault_accounts_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_events" ADD CONSTRAINT "vault_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_events" ADD CONSTRAINT "vault_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vault_access_user_id_index" ON "vault_access" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "vault_access_team_id_index" ON "vault_access" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "vault_account_sites_account_id_index" ON "vault_account_sites" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "vault_accounts_workspace_id_name_index" ON "vault_accounts" USING btree ("workspace_id","name");--> statement-breakpoint
CREATE INDEX "vault_events_workspace_id_created_at_index" ON "vault_events" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "vault_events_user_id_created_at_index" ON "vault_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "vault_events_item_id_created_at_index" ON "vault_events" USING btree ("item_id","created_at");