import type { RowKind } from "@/modules/monitoring/renewals";

export const RENEWAL_LABELS: Record<RowKind, string> = {
  domain: "Domain", ssl: "SSL", hosting: "Hosting", theme_license: "Theme license", email: "Email", other: "Other",
};
export const SOURCE_LABELS: Record<string, string> = { rdap: "RDAP", whois: "WHOIS", manual: "By hand", certificate: "Certificate" };
