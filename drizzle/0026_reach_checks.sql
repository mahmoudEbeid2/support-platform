CREATE TABLE "reach_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"site_id" uuid NOT NULL,
	"ticket_id" uuid,
	"user_id" uuid,
	"verdict" text NOT NULL,
	"result" jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "reach_checks" ADD CONSTRAINT "reach_checks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reach_checks" ADD CONSTRAINT "reach_checks_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reach_checks" ADD CONSTRAINT "reach_checks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reach_checks_site_id_at_index" ON "reach_checks" USING btree ("site_id","at");--> statement-breakpoint
-- These roles exist already, so their default grants have to be added here.
INSERT INTO "role_permissions" ("workspace_id", "role_id", "permission") SELECT "workspace_id", "id", 'monitoring.reach' FROM "roles" WHERE "system_key" IN ('admin', 'developer', 'designer') ON CONFLICT DO NOTHING;
