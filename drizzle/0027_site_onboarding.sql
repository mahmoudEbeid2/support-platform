CREATE TABLE "site_onboarding" (
	"site_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"run" uuid NOT NULL,
	"started_by" uuid,
	"started_at" timestamp with time zone NOT NULL,
	"batch" uuid,
	"parts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"queued_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"hidden_at" timestamp with time zone,
	"notified" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contact_profiles" ADD COLUMN "suggested" jsonb;--> statement-breakpoint
ALTER TABLE "site_onboarding" ADD CONSTRAINT "site_onboarding_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_onboarding" ADD CONSTRAINT "site_onboarding_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_onboarding" ADD CONSTRAINT "site_onboarding_started_by_users_id_fk" FOREIGN KEY ("started_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "site_onboarding_batch_index" ON "site_onboarding" USING btree ("batch");--> statement-breakpoint
CREATE INDEX "site_onboarding_open_ix" ON "site_onboarding" USING btree ("started_at") WHERE finished_at is null;