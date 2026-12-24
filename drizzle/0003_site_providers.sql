CREATE TABLE "ip_info" (
	"ip" text PRIMARY KEY NOT NULL,
	"org" text,
	"network" text,
	"asn" integer,
	"as_name" text,
	"country" text,
	"checked_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "site_providers" (
	"site_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"host" text NOT NULL,
	"registrar" text,
	"registrar_raw" text,
	"registrar_iana_id" text,
	"registrar_url" text,
	"hosting_org" text,
	"hosting_raw" text,
	"hosting_ip" text,
	"hosting_asn" integer,
	"hosting_country" text,
	"behind_proxy" boolean DEFAULT false NOT NULL,
	"dns_provider" text,
	"dns_raw" text[],
	"email_provider" text,
	"email_raw" text[],
	"error" text,
	"checked_at" timestamp with time zone,
	"registrar_manual" text,
	"hosting_manual" text,
	"dns_manual" text,
	"email_manual" text,
	"registrar_notes" text,
	"hosting_notes" text,
	"dns_notes" text,
	"email_notes" text
);
--> statement-breakpoint
ALTER TABLE "site_providers" ADD CONSTRAINT "site_providers_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_providers" ADD CONSTRAINT "site_providers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;