CREATE TABLE "link_access" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"link_id" uuid NOT NULL,
	"user_id" uuid,
	"team_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "link_access_linkId_userId_unique" UNIQUE("link_id","user_id"),
	CONSTRAINT "link_access_linkId_teamId_unique" UNIQUE("link_id","team_id"),
	CONSTRAINT "link_access_one" CHECK (num_nonnulls("link_access"."user_id", "link_access"."team_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "link_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"role" text NOT NULL,
	"link_id" uuid,
	"version_id" uuid,
	"file_name" text NOT NULL,
	"mime" text NOT NULL,
	"size" integer NOT NULL,
	"storage_key" text NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "link_files_storageKey_unique" UNIQUE("storage_key")
);
--> statement-breakpoint
CREATE TABLE "link_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"link_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"url" text NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"ticket_id" uuid,
	"ticket_number" integer,
	"is_current" boolean DEFAULT false NOT NULL,
	"review" text DEFAULT 'none' NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"external_id" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "link_versions_linkId_number_unique" UNIQUE("link_id","number"),
	CONSTRAINT "link_versions_linkId_externalId_unique" UNIQUE("link_id","external_id")
);
--> statement-breakpoint
CREATE TABLE "links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"site_id" uuid,
	"type" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'current' NOT NULL,
	"is_pinned" boolean DEFAULT false NOT NULL,
	"private" boolean DEFAULT false NOT NULL,
	"source" text NOT NULL,
	"source_meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"source_account_id" uuid,
	"created_by" uuid,
	"health" text DEFAULT 'unknown' NOT NULL,
	"health_failures" integer DEFAULT 0 NOT NULL,
	"health_note" text,
	"health_checked_at" timestamp with time zone,
	"broken_since" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "link_access" ADD CONSTRAINT "link_access_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_access" ADD CONSTRAINT "link_access_link_id_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."links"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_access" ADD CONSTRAINT "link_access_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_access" ADD CONSTRAINT "link_access_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_files" ADD CONSTRAINT "link_files_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_files" ADD CONSTRAINT "link_files_link_id_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."links"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_files" ADD CONSTRAINT "link_files_version_id_link_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."link_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_files" ADD CONSTRAINT "link_files_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_versions" ADD CONSTRAINT "link_versions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_versions" ADD CONSTRAINT "link_versions_link_id_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."links"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_versions" ADD CONSTRAINT "link_versions_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_versions" ADD CONSTRAINT "link_versions_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "links" ADD CONSTRAINT "links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "link_access_user_id_index" ON "link_access" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "link_access_team_id_index" ON "link_access" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "link_files_link_id_index" ON "link_files" USING btree ("link_id");--> statement-breakpoint
CREATE INDEX "link_files_version_id_index" ON "link_files" USING btree ("version_id");--> statement-breakpoint
CREATE UNIQUE INDEX "link_versions_one_current" ON "link_versions" USING btree ("link_id") WHERE "link_versions"."is_current";--> statement-breakpoint
CREATE INDEX "links_workspace_id_site_id_index" ON "links" USING btree ("workspace_id","site_id");--> statement-breakpoint
CREATE UNIQUE INDEX "links_one_current_design" ON "links" USING btree ("workspace_id",coalesce("site_id"::text, ''),lower("name")) WHERE "links"."type" = 'design' and "links"."status" = 'current';