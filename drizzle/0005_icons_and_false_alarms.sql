CREATE TABLE "site_icons" (
	"site_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"data" "bytea",
	"content_type" text,
	"source_url" text,
	"version" text,
	"site_url" text NOT NULL,
	"checked_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "incidents" ADD COLUMN "false_alarm_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "incidents" ADD COLUMN "false_alarm_by" uuid;--> statement-breakpoint
ALTER TABLE "site_icons" ADD CONSTRAINT "site_icons_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_icons" ADD CONSTRAINT "site_icons_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_false_alarm_by_users_id_fk" FOREIGN KEY ("false_alarm_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;