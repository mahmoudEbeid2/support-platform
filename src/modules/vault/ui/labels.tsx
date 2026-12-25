import { CircleHelp, KeyRound, Lock } from "lucide-react";
import { Badge } from "@/ui/kit";
import { ACCESS_LABELS, ROLE_LABELS, type AccessStatus, type SiteRole } from "../constants";

const LOOK = { have_access: { tone: "ok", icon: KeyRound }, no_access: { tone: "warn", icon: Lock }, unknown: { tone: "off", icon: CircleHelp } } as const;

/** Whether we can get in there. The note says who can. */
export const AccessBadge = ({ status, note }: { status: AccessStatus; note?: string }) => (
  <span className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
    <Badge {...LOOK[status]}>{ACCESS_LABELS[status]}</Badge>
    {note && <span dir="auto" className="type-hint wrap-anywhere text-muted">{note}</span>}
  </span>
);

/** What an account does for a site. */
export const RoleBadges = ({ roles }: { roles: SiteRole[] }) => <>{roles.map((r) => <Badge key={r}>{ROLE_LABELS[r]}</Badge>)}</>;
