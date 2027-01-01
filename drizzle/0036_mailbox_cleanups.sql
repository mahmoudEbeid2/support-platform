CREATE TABLE "mailbox_cleanups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"mailbox_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"state" text DEFAULT 'preview' NOT NULL,
	"rules" jsonb NOT NULL,
	"what" text NOT NULL,
	"server" text NOT NULL,
	"mode" text,
	"found" jsonb,
	"uids" jsonb,
	"progress" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"used_mb" double precision,
	"limit_mb" double precision,
	"used_after_mb" double precision,
	"lease" uuid,
	"lease_until" timestamp with time zone,
	"next_at" timestamp with time zone,
	"tries" integer DEFAULT 0 NOT NULL,
	"cancel_asked" boolean DEFAULT false NOT NULL,
	"copy_state" text,
	"copy_at" timestamp with time zone,
	"error" text,
	"expires_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "vault_events" ADD COLUMN "detail" text;--> statement-breakpoint
ALTER TABLE "mailbox_cleanups" ADD CONSTRAINT "mailbox_cleanups_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_cleanups" ADD CONSTRAINT "mailbox_cleanups_mailbox_id_site_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."site_mailboxes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mailbox_cleanups" ADD CONSTRAINT "mailbox_cleanups_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mailbox_cleanups_mailbox_id_created_at_index" ON "mailbox_cleanups" USING btree ("mailbox_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "mailbox_cleanups_one_open" ON "mailbox_cleanups" USING btree ("mailbox_id") WHERE "mailbox_cleanups"."state" in ('preview', 'ready', 'running');--> statement-breakpoint
INSERT INTO "role_permissions" ("workspace_id", "role_id", "permission") SELECT "workspace_id", "id", 'vault.cleanup' FROM "roles" WHERE "system_key" = 'admin' ON CONFLICT DO NOTHING;