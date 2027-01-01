CREATE TABLE "cleanup_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"scope" jsonb NOT NULL,
	"rules" jsonb NOT NULL,
	"every" text NOT NULL,
	"weekday" integer DEFAULT 0 NOT NULL,
	"monthday" integer DEFAULT 1 NOT NULL,
	"at" text NOT NULL,
	"dry_run" boolean DEFAULT false NOT NULL,
	"tried" boolean DEFAULT false NOT NULL,
	"next_at" timestamp with time zone,
	"saved_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cleanup_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"policy_id" uuid,
	"policy_name" text,
	"every" text,
	"created_by" uuid NOT NULL,
	"state" text DEFAULT 'preview' NOT NULL,
	"scope" jsonb NOT NULL,
	"rules" jsonb NOT NULL,
	"what" text NOT NULL,
	"mode" text,
	"dry" boolean DEFAULT false NOT NULL,
	"skipped" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"off" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"summary" jsonb,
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
ALTER TABLE "mailbox_cleanups" ADD COLUMN "run_id" uuid;--> statement-breakpoint
ALTER TABLE "mailbox_cleanups" ADD COLUMN "host" text;--> statement-breakpoint
ALTER TABLE "mailbox_cleanups" ADD COLUMN "into_trash" jsonb;--> statement-breakpoint
ALTER TABLE "cleanup_policies" ADD CONSTRAINT "cleanup_policies_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cleanup_policies" ADD CONSTRAINT "cleanup_policies_saved_by_users_id_fk" FOREIGN KEY ("saved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cleanup_runs" ADD CONSTRAINT "cleanup_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cleanup_runs" ADD CONSTRAINT "cleanup_runs_policy_id_cleanup_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."cleanup_policies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cleanup_runs" ADD CONSTRAINT "cleanup_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cleanup_policies_workspace_id_next_at_index" ON "cleanup_policies" USING btree ("workspace_id","next_at");--> statement-breakpoint
CREATE INDEX "cleanup_runs_workspace_id_created_at_index" ON "cleanup_runs" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "cleanup_runs_policy_id_created_at_index" ON "cleanup_runs" USING btree ("policy_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "cleanup_runs_one_policy" ON "cleanup_runs" USING btree ("workspace_id") WHERE "cleanup_runs"."policy_name" is not null and "cleanup_runs"."state" in ('preview', 'running');--> statement-breakpoint
ALTER TABLE "mailbox_cleanups" ADD CONSTRAINT "mailbox_cleanups_run_id_cleanup_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."cleanup_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mailbox_cleanups_run_id_index" ON "mailbox_cleanups" USING btree ("run_id");