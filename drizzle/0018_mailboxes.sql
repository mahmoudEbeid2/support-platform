CREATE TABLE "mailbox_access" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"mailbox_id" uuid NOT NULL,
	"user_id" uuid,
	"team_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mailbox_access_mailboxId_userId_unique" UNIQUE("mailbox_id","user_id"),
	CONSTRAINT "mailbox_access_mailboxId_teamId_unique" UNIQUE("mailbox_id","team_id"),
	CONSTRAINT "mailbox_access_one" CHECK (num_nonnulls("mailbox_access"."user_id", "mailbox_access"."team_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "site_mailboxes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"site_id" uuid NOT NULL,
	"address" text NOT NULL,
	"provider" text DEFAULT '' NOT NULL,
	"webmail_url" text,
	"username" text NOT NULL,
	"secret_enc" text,
	"notes_enc" text,
	"incoming_type" text DEFAULT 'imap' NOT NULL,
	"incoming_host" text DEFAULT '' NOT NULL,
	"incoming_port" integer DEFAULT 993 NOT NULL,
	"incoming_security" text DEFAULT 'ssl' NOT NULL,
	"outgoing_host" text DEFAULT '' NOT NULL,
	"outgoing_port" integer DEFAULT 465 NOT NULL,
	"outgoing_security" text DEFAULT 'ssl' NOT NULL,
	"password_changed_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mailbox_access" ADD CONSTRAINT "mailbox_access_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_access" ADD CONSTRAINT "mailbox_access_mailbox_id_site_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."site_mailboxes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_access" ADD CONSTRAINT "mailbox_access_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_access" ADD CONSTRAINT "mailbox_access_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD CONSTRAINT "site_mailboxes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_mailboxes" ADD CONSTRAINT "site_mailboxes_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mailbox_access_user_id_index" ON "mailbox_access" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "mailbox_access_team_id_index" ON "mailbox_access" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "site_mailboxes_site_id_index" ON "site_mailboxes" USING btree ("site_id");--> statement-breakpoint
CREATE UNIQUE INDEX "site_mailboxes_address" ON "site_mailboxes" USING btree ("workspace_id","address") WHERE "site_mailboxes"."archived_at" is null;