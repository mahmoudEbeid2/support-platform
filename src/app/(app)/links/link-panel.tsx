"use client";

import { Archive, ArchiveRestore, Check, Download, Ellipsis, ExternalLink, Eye, GitCompareArrows, Pencil, Pin, PinOff, Plus, Users } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { approveAction, currentAction, importAction, pinAction, reviewAction, statusAction } from "@/modules/links/actions";
import { accountsFor } from "@/modules/links/match";
import type { LinkDetails } from "@/modules/links/service";
import { SOURCE_INFO, sourceText } from "@/modules/links/source";
import { Compare } from "@/modules/links/ui/compare";
import { HealthBadge, linkFile, PrivateBadge, SourceBadge, StatusBadge } from "@/modules/links/ui/parts";
import { AccountDialog } from "@/modules/vault/ui/account-dialog";
import type { FormContext } from "@/modules/vault/ui/account-dialog";
import { ConfirmDialog, Sheet } from "@/ui/dialog";
import { ActionButton, useAction } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, Button, buttonStyle, Details, Notice, textLink } from "@/ui/kit";
import { DropdownMenu } from "@/ui/menu";
import { SiteIcon } from "@/ui/site-icon";
import { Timeline } from "@/ui/timeline";
import type { LinkContext } from "./context";
import { EditLinkDialog, LinkAccessDialog, VersionDialog } from "./link-dialogs";

export interface PanelProps {
  link: LinkDetails;
  /** Null for people who can't change links. */
  context: LinkContext | null;
  accounts: { id: string; name: string; provider: string }[] | null;
  accountForm: FormContext | null;
  tz: string;
  mayTickets: boolean;
  /** On the page of a site: its name is there already. */
  siteId?: string;
}

/** One link: what it is, all its versions, and where it comes from. `closeTo`: the address without it. */
export function LinkPanel({ closeTo, ...p }: PanelProps & { closeTo: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(true);
  return (
    <Sheet
      side="end" open={open} className="w-full max-w-full md:w-[30rem]" returnFocus={() => document.getElementById(`link-${p.link.id}`)}
      onOpenChange={(on) => { setOpen(on); if (!on) router.replace(closeTo, { scroll: false }); }}
      title={<span dir="auto" className="block wrap-anywhere">{p.link.name}</span>}
    >
      <Content {...p} />
    </Sheet>
  );
}

const Section = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => (
  <section className="space-y-3 border-t border-line pt-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="type-label">{title}</h3>{action}</div>
    {children}
  </section>
);

function Content({ link: l, context, accounts, accountForm, tz, mayTickets, siteId }: PanelProps) {
  const [pending, run] = useAction();
  const [dialog, setDialog] = useState<"edit" | "access" | "archive" | null>(null);
  const manage = l.canManage && context;
  const close = () => setDialog(null);
  const current = l.history.find((v) => v.isCurrent) ?? l.history[0]!;
  const waiting = l.history.find((v) => v.review === "waiting");
  const archived = l.status === "archived";
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <SourceBadge source={l.source} meta={l.sourceMeta} /><StatusBadge status={l.status} waiting={l.waiting} />{l.private && <PrivateBadge />}{!archived && <HealthBadge health={l.health} />}
      </div>
      {!siteId && (l.site ? <Link href={`/sites/${l.site.id}/links`} className="flex w-fit items-center gap-2 rounded-control hover:text-brand"><SiteIcon name={l.site.name} src={l.site.icon} /> <span className="wrap-anywhere">{l.site.name}</span></Link> : <p className="text-muted">For all sites</p>)}
      {l.health === "broken" && <Notice tone="error" title={l.type === "staging" ? "The staging site is down" : "It doesn't open any more"}>{`${l.healthNote ? `${l.healthNote.replace(/\.$/, "")}. ` : ""}${l.type === "staging" ? "If it moved, add" : "Add"} a new version with the right address, or archive it.`}</Notice>}
      {l.thumb && (
        <a href={l.url} target="_blank" rel="noreferrer" tabIndex={-1} aria-hidden className="block overflow-hidden rounded-control border border-line-strong bg-surface-2">
          {/* eslint-disable-next-line @next/next/no-img-element -- behind the login */}
          <img src={linkFile(l.thumb)} alt="" className="max-h-56 w-full object-contain" />
        </a>
      )}
      <div className="flex flex-wrap gap-2">
        <a href={l.url} target="_blank" rel="noreferrer" className={buttonStyle()}>Open <ExternalLink aria-hidden /></a>
        {manage && !archived && <VersionDialog link={l} context={context} trigger={<Button variant="secondary"><Plus /> New version</Button>} />}
        {manage && !archived && !waiting && current.review !== "approved" && <ActionButton action={reviewAction.bind(null, current.id)}><Eye /> Request review</ActionButton>}
        {manage && (
          <DropdownMenu
            trigger={<Button variant="secondary" size="icon" aria-label="More actions" disabled={pending}><Ellipsis /></Button>}
            groups={[
              [
                { label: "Edit", icon: Pencil, onSelect: () => setTimeout(() => setDialog("edit")) },
                { label: "Who can see it", icon: Users, onSelect: () => setTimeout(() => setDialog("access")) },
                { label: l.isPinned ? "Unpin" : "Pin at the top", icon: l.isPinned ? PinOff : Pin, onSelect: () => run(() => pinAction(l.id, !l.isPinned)) },
                ...(context.figma && l.source === "figma" && l.sourceMeta.file ? [{ label: "Import versions from Figma", icon: Download, onSelect: () => run(() => importAction(l.id)) }] : []),
              ],
              [archived ? { label: "Restore", icon: ArchiveRestore, onSelect: () => run(() => statusAction(l.id, "current")) } : { label: "Archive", icon: Archive, danger: true, onSelect: () => setTimeout(() => setDialog("archive")) }],
            ]}
          />
        )}
      </div>
      {waiting && (
        <div className="space-y-3 rounded-control border border-warn-border bg-warn-bg p-3">
          <p className="text-fg-2"><span className="font-medium text-warn-text">v{waiting.number} is waiting for a review.</span>{waiting.isCurrent ? "" : " When it is approved, it becomes the current one."}</p>
          <div className="flex flex-wrap gap-2">
            <a href={waiting.url} target="_blank" rel="noreferrer" className={buttonStyle({ variant: "secondary" })}>Open v{waiting.number} <ExternalLink aria-hidden /></a>
            {manage && !archived && <ActionButton action={approveAction.bind(null, waiting.id)}><Check /> Approve</ActionButton>}
          </div>
        </div>
      )}
      <Section title="Version history">
        <Timeline items={l.history.map((v) => ({
          id: v.id, tone: v.isCurrent ? "ok" as const : v.review === "waiting" ? "warn" as const : "team" as const, title: `v${v.number}`,
          time: <RelativeTime date={v.at} exact={formatDate(v.at, tz)} />,
          children: (
            <div className="space-y-2">
              <p className="flex flex-wrap items-center gap-2">{v.isCurrent && <Badge tone="ok">Current</Badge>}{v.review === "waiting" && <Badge tone="warn">Waiting for a review</Badge>}{v.review === "approved" && <Badge icon={Check}>Approved</Badge>}{v.by && <span>{v.by}</span>}{v.ticketNumber && (mayTickets ? <Link href={`/tickets/${v.ticketNumber}`} className={textLink}>Ticket <span className="num">#{v.ticketNumber}</span></Link> : <span>Ticket <span className="num">#{v.ticketNumber}</span></span>)}</p>
              {v.note && <p dir="auto" className="whitespace-pre-line text-fg-2">{v.note}</p>}
              {(v.before || v.after) && <div className="flex gap-2">{([["Before", v.before], ["After", v.after]] as const).map(([label, id]) => id && (
                <a key={label} href={linkFile(id)} target="_blank" rel="noreferrer" className="type-hint space-y-1 text-hint">
                  {/* eslint-disable-next-line @next/next/no-img-element -- behind the login */}
                  <img src={linkFile(id, true)} alt="" className="h-20 w-28 rounded-control border border-line-strong object-cover" /><span className="block">{label}</span>
                </a>
              ))}</div>}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <a href={v.url} target="_blank" rel="noreferrer" className={`${textLink} inline-flex items-center gap-1`}>Open this version <ExternalLink size={14} aria-hidden /></a>
                {!v.isCurrent && <Compare link={l} tz={tz} start={{ left: v.id, right: current.id }} trigger={<button type="button" className={`${textLink} inline-flex items-center gap-1 rounded-control`}><GitCompareArrows size={14} aria-hidden /> Compare with current</button>} />}
                {manage && !archived && !v.isCurrent && v.review !== "waiting" && <button type="button" disabled={pending} onClick={() => run(() => currentAction(v.id))} className={`${textLink} rounded-control`}>Make current</button>}
              </div>
            </div>
          ),
        }))} />
      </Section>
      <Section title="Where does this link come from?">
        <Details items={[
          ["Source", sourceText(l.source, l.sourceMeta)],
          ...(l.sourceMeta.project ? [["Project", l.sourceMeta.project] as [string, ReactNode]] : []),
          ...(accounts && (l.source !== "web" || l.sourceAccountId) ? [["Account", <Account key="a" link={l} accounts={accounts} form={accountForm} edit={manage ? () => setDialog("edit") : null} />] as [string, ReactNode]] : []),
          ["Address", <span key="u" className="type-hint wrap-anywhere text-muted">{l.url}</span>],
          ["Added", `${formatDate(l.createdAt, tz, false)}${l.createdBy ? ` by ${l.createdBy}` : ""}`],
          ["Last check", l.healthCheckedAt ? <span key="h"><RelativeTime date={l.healthCheckedAt} exact={formatDate(l.healthCheckedAt, tz)} />{l.healthNote && l.health !== "broken" && <span className="type-hint block text-hint">{l.healthNote}</span>}</span> : l.type === "staging" ? "Not yet. We look every 5 minutes." : "Not yet. We look once a day."],
        ]} />
      </Section>
      {manage && dialog === "edit" && <EditLinkDialog link={l} context={context} fixed={!!siteId} open onClose={close} />}
      {manage && dialog === "access" && <LinkAccessDialog link={l} context={context} open onClose={close} />}
      <ConfirmDialog open={dialog === "archive"} onOpenChange={(on) => !on && close()} title={`Archive ${l.name}?`} confirm="Archive" onConfirm={() => run(() => statusAction(l.id, "archived"))}>It leaves the list, and isn&apos;t checked any more. Its versions stay, and you can restore it.</ConfirmDialog>
    </div>
  );
}

/** The account it is in, or the ones it could be in. */
function Account({ link: l, accounts, form, edit }: { link: LinkDetails; accounts: NonNullable<PanelProps["accounts"]>; form: FormContext | null; edit: (() => void) | null }) {
  const mine = accounts.find((a) => a.id === l.sourceAccountId);
  if (mine) return <Link href={`/accounts/${mine.id}`} className={textLink}>{mine.name}</Link>;
  if (l.sourceAccountId) return <span className="text-muted">An account you can&apos;t see</span>;
  const fits = accountsFor(l.source, accounts);
  const { label, company } = SOURCE_INFO[l.source];
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="text-muted">{fits.length ? `Not chosen. Maybe ${fits.map((a) => a.name).join(" or ")}.` : `No ${label} account is saved`}</span>
      {edit && fits.length > 0 && <button type="button" onClick={edit} className={`${textLink} rounded-control`}>Choose</button>}
      {!fits.length && form && <AccountDialog start={{ kind: ["figma", "canva", "adobe_xd", "behance"].includes(l.source) ? "design" : "other", provider: company[0] }} context={form} stay trigger={<button type="button" className={`${textLink} rounded-control`}>Add account</button>} />}
    </span>
  );
}
