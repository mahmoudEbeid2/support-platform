import { CircleCheck, CircleHelp, Clock, FileText, FlaskConical, FolderOpen, Globe, Link2, Lock, Palette, Unlink, type LucideIcon } from "lucide-react";
import { cn } from "@/ui/cn";
import { formatDate } from "@/ui/format";
import { Badge, type Tone } from "@/ui/kit";
import { LINK_STATUS_LABELS, type HealthState, type LinkKind, type LinkStatus } from "../constants";
import { sourceText, type SourceKey, type SourceMeta } from "../source";

export const KIND_ICONS: Record<LinkKind, LucideIcon> = { design: Palette, brand: FileText, files: FolderOpen, staging: FlaskConical, other: Link2 };

export const SourceBadge = ({ source, meta }: { source: SourceKey; meta: SourceMeta }) => <Badge icon={source === "web" ? Globe : undefined}>{sourceText(source, meta)}</Badge>;

const HEALTH: Record<HealthState, { label: string; tone: Tone; icon: LucideIcon }> = {
  unknown: { label: "Not checked yet", tone: "off", icon: Clock },
  ok: { label: "Opens", tone: "ok", icon: CircleCheck },
  private: { label: "Can't check (private)", tone: "off", icon: CircleHelp },
  broken: { label: "Doesn't open", tone: "bad", icon: Unlink },
};
export const HealthBadge = ({ health }: { health: HealthState }) => <Badge tone={HEALTH[health].tone} icon={HEALTH[health].icon}>{HEALTH[health].label}</Badge>;
export const PrivateBadge = () => <Badge icon={Lock}>Private</Badge>;
/** Current is what everyone expects, so only the rest is said. */
export const StatusBadge = ({ status, waiting }: { status: LinkStatus; waiting: number | null }) =>
  status === "archived" ? <Badge tone="off">{LINK_STATUS_LABELS.archived}</Badge> : waiting ? <Badge tone="warn">v{waiting} waits for a review</Badge> : status === "in_review" ? <Badge tone="warn">{LINK_STATUS_LABELS.in_review}</Badge> : null;

export const linkFile = (id: string, small = false) => `/api/links/files/${id}${small ? "?thumb" : ""}`;

/** The picture of a link, or the icon of its kind. */
export const LinkPicture = ({ id, kind, className }: { id: string | null; kind: LinkKind; className?: string }) => {
  const Icon = KIND_ICONS[kind];
  return (
    <span aria-hidden className={cn("flex shrink-0 items-center justify-center overflow-hidden rounded-control border border-line bg-surface-2 text-muted", className)}>
      {id
        // eslint-disable-next-line @next/next/no-img-element -- behind the login
        ? <img src={linkFile(id, true)} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
        : <Icon size={20} />}
    </span>
  );
};

/** "v3 · 12 Dec 2026 by Rahma" */
export const versionLine = (v: { number: number; at: Date; by: string | null }, tz: string) => `v${v.number} · ${formatDate(v.at, tz, false)}${v.by ? ` by ${v.by}` : ""}`;
