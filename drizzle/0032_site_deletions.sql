CREATE TABLE "site_deletion_parts" (
	"deletion_id" uuid NOT NULL,
	"position" bigint NOT NULL,
	"body" text NOT NULL,
	CONSTRAINT "site_deletion_parts_deletion_id_position_pk" PRIMARY KEY("deletion_id","position")
);
--> statement-breakpoint
CREATE TABLE "site_deletions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"site_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"status" text DEFAULT 'stopping' NOT NULL,
	"file_name" text NOT NULL,
	"requested_by" uuid NOT NULL,
	"ip" text,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"files" text[] DEFAULT '{}'::text[] NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "site_deletion_parts" ADD CONSTRAINT "site_deletion_parts_deletion_id_site_deletions_id_fk" FOREIGN KEY ("deletion_id") REFERENCES "public"."site_deletions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_deletions" ADD CONSTRAINT "site_deletions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_deletions" ADD CONSTRAINT "site_deletions_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "site_deletions_one_open" ON "site_deletions" USING btree ("site_id") WHERE status not in ('done', 'failed');--> statement-breakpoint
INSERT INTO "role_permissions" ("workspace_id", "role_id", "permission") SELECT "workspace_id", "role_id", 'core.sites.archive' FROM "role_permissions" WHERE "permission" = 'core.sites.delete' ON CONFLICT DO NOTHING;
