"use client";

import { LoaderCircle } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { accessAction, previewAction } from "@/modules/links/actions";
import { LINK_KIND_LABELS, LINK_KINDS, type LinkKind } from "@/modules/links/constants";
import { accountsFor } from "@/modules/links/match";
import type { LinkDetails, LinkPreview, LinkView } from "@/modules/links/service";
import { detectSource, kindOf, nameFromAddress, SOURCE_INFO, type SourceKey } from "@/modules/links/source";
import { LinkPicture, SourceBadge } from "@/modules/links/ui/parts";
import { PictureInput } from "@/modules/links/ui/picture-input";
import { Dialog } from "@/ui/dialog";
import { ActionForm } from "@/ui/form";
import { Field, Input, Notice, Select, Textarea } from "@/ui/kit";
import { PickList } from "@/ui/pick-list";
import { toast } from "@/ui/toast";
import { addLinkAction, addVersionAction, editLinkAction } from "./actions";
import type { LinkContext } from "./context";

/** Looks at what was pasted, a moment after the typing stops. */
function useLook(url: string) {
  const [seen, setSeen] = useState<{ url: string; value?: LinkPreview; error?: string } | null>(null);
  const source = detectSource(url);
  const known = !!source;
  useEffect(() => {
    if (!known) return;
    let over = false;
    const timer = setTimeout(() => {
      void previewAction(url).catch(() => ({ error: "We couldn't look at it now." })).then((a) => { if (!over) setSeen({ url, ...a }); });
    }, 500);
    return () => { over = true; clearTimeout(timer); };
  }, [url, known]);
  const now = seen?.url === url ? seen : null;
  return { source, looking: known && !now, look: now?.value ?? null, error: now?.error };
}
type Looked = ReturnType<typeof useLook>;

const HINT = {
  ok: "", private: "It asks for a login, so we can't see its name. That is fine.", unsure: "It doesn't let us look, so we can't see its name. That is fine.",
  gone: "It doesn't open. Check the address.", down: "It doesn't answer now. You can save it anyway.",
};

/** What we found out about the address. */
function Detected({ look: { source, looking, look }, kind }: { look: Looked; kind: LinkKind }) {
  if (!source) return null;
  return (
    <div role="status" className="flex items-center gap-3 rounded-control border border-line bg-surface-2 p-2">
      <LinkPicture id={look?.thumb ?? null} kind={kind} className="h-14 w-20" />
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2"><SourceBadge source={source.key} meta={look?.meta ?? source.meta} />{looking && <span className="type-hint flex items-center gap-1 text-muted"><LoaderCircle size={14} aria-hidden className="animate-spin" /> Looking…</span>}</div>
        {look?.title && <p dir="auto" className="truncate text-fg-2">{look.title}</p>}
        {look && HINT[look.opens] && <p className={`type-hint ${look.opens === "gone" ? "text-warn-text" : "text-hint"}`}>{HINT[look.opens]}</p>}
      </div>
    </div>
  );
}

const Check = ({ name, children, defaultChecked, checked, onChange }: { name: string; children: ReactNode; defaultChecked?: boolean; checked?: boolean; onChange?: (on: boolean) => void }) => (
  <label className="flex items-start gap-2 text-fg-2"><input type="checkbox" name={name} defaultChecked={defaultChecked} checked={checked} onChange={onChange && ((e) => onChange(e.target.checked))} className="mt-0.5" /> <span>{children}</span></label>
);

/** A design for a page of the redesign moves that page on. */
function PageField({ context, siteId }: { context: LinkContext; siteId: string }) {
  const list = context.pages.filter((p) => p.siteId === siteId);
  return list.length > 0 && (
    <Field label="Redesign page (optional)">
      <Select name="page" key={siteId}><option value="">None</option>{list.map((p) => <option key={p.id} value={p.id}>{p.name}{p.linkId ? " (has a design)" : ""}</option>)}</Select>
    </Field>
  );
}

function TicketField({ context, siteId }: { context: LinkContext; siteId: string }) {
  const list = context.tickets.filter((t) => !siteId || !t.siteId || t.siteId === siteId);
  return list.length > 0 && (
    <Field label="Ticket (optional)">
      <Select name="ticket" key={siteId}><option value="">None</option>{list.map((t) => <option key={t.id} value={t.number}>#{t.number} {t.title}</option>)}</Select>
    </Field>
  );
}

/** Which of our accounts it is in. One that fits is chosen already. */
function AccountField({ context, source, value }: { context: LinkContext; source: SourceKey | null; value?: string | null }) {
  const [chosen, setChosen] = useState(value === undefined ? null : (value ?? ""));
  if (!context.accounts || !source || (source === "web" && !value)) return null;
  const fits = accountsFor(source, context.accounts);
  const id = chosen ?? (fits.length === 1 ? fits[0]!.id : "");
  const { label } = SOURCE_INFO[source];
  const rest = context.accounts.filter((a) => !fits.includes(a));
  return (
    <Field label="Account it is in" hint={fits.length > 1 && !id ? `${fits.length} accounts are at ${label}. Choose one.` : !fits.length ? `No ${label} account is in Accounts yet.` : undefined}>
      <Select name="sourceAccountId" value={id} onChange={(e) => setChosen(e.target.value)}>
        <option value="">Not known</option>
        {fits.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        {rest.length > 0 && <optgroup label="Others">{rest.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</optgroup>}
      </Select>
    </Field>
  );
}

const SiteField = ({ context, value, onChange }: { context: LinkContext; value: string; onChange: (id: string) => void }) => (
  <Field label="Site">
    <Select name="siteId" value={value} onChange={(e) => onChange(e.target.value)} required={!context.withoutSite}>
      <option value="">{context.withoutSite ? "All sites (workspace)" : "Choose a site"}</option>
      {context.sites.map((s) => <option key={s.id} value={s.id}>{s.name === s.domain ? s.name : `${s.name} (${s.domain})`}</option>)}
    </Select>
  </Field>
);
const KindField = ({ value, onChange }: { value: LinkKind; onChange: (k: LinkKind) => void }) => (
  <Field label="Type"><Select name="type" value={value} onChange={(e) => onChange(e.target.value as LinkKind)}>{LINK_KINDS.map((k) => <option key={k} value={k}>{LINK_KIND_LABELS[k]}</option>)}</Select></Field>
);

interface Shown { trigger?: ReactNode; open?: boolean; onClose?: () => void }
function useShown({ open, onClose }: Shown) {
  const [own, setOwn] = useState(open ?? false);
  return [own, (on: boolean) => { setOwn(on); if (!on) onClose?.(); }] as const;
}

/** `siteId`: of the page it is on, and then it can't be changed. */
export function AddLinkDialog({ context, siteId, start, onSaved, ...shown }: Shown & { context: LinkContext; siteId?: string; start?: { url: string; note?: string }; onSaved?: (id: string) => void }) {
  const [open, setOpen] = useShown(shown);
  return (
    <Dialog open={open} onOpenChange={setOpen} trigger={shown.trigger} title="Add link" description="A design, the brand files, a folder or a staging site. Paste its address." className="max-w-xl">
      <AddForm context={context} siteId={siteId} start={start} onDone={(id) => { setOpen(false); toast.success("Link added."); onSaved?.(id); }} />
    </Dialog>
  );
}

function AddForm({ context, siteId, start, onDone }: { context: LinkContext; siteId?: string; start?: { url: string; note?: string }; onDone: (id: string) => void }) {
  const [url, setUrl] = useState(start?.url ?? "");
  const [site, setSite] = useState(siteId ?? (context.sites.length === 1 && !context.withoutSite ? context.sites[0]!.id : ""));
  // Null: what we suggest.
  const [name, setName] = useState<string | null>(null);
  const [kind, setKind] = useState<LinkKind | null>(null);
  const look = useLook(url);
  const type = kind ?? kindOf(look.source, url);
  return (
    <ActionForm submit="Add link" action={addLinkAction} onDone={onDone}>
      <div className="space-y-2">
        <Field label="Address"><Input name="url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} required autoFocus={!start} placeholder="https://www.figma.com/design/…" /></Field>
        <Detected look={look} kind={type} />
      </div>
      <input type="hidden" name="thumb" value={look.look?.thumb ?? ""} />
      {siteId ? <input type="hidden" name="siteId" value={siteId} /> : <SiteField context={context} value={site} onChange={setSite} />}
      <Field label="Name" hint={type === "design" ? "The page or part it is for. One design with a name is the current one: an older one with the same name is archived." : undefined}>
        <Input name="name" dir="auto" value={name ?? look.look?.title ?? nameFromAddress(url)} onChange={(e) => setName(e.target.value)} maxLength={120} required placeholder={type === "design" ? "Homepage" : "Brand kit"} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <KindField value={type} onChange={setKind} />
        <Field label="Status"><Select name="status" defaultValue="current"><option value="current">Current</option><option value="in_review">Waiting for a review</option></Select></Field>
        <AccountField key={look.source?.key} context={context} source={look.source?.key ?? null} />
        <TicketField context={context} siteId={site} />
        {type === "design" && <PageField context={context} siteId={site} />}
      </div>
      <Field label="Note (optional)"><Textarea name="note" dir="auto" rows={2} maxLength={2000} defaultValue={start?.note} /></Field>
      <div className="grid gap-2 sm:grid-cols-2">
        <Check name="isPinned">Pin it at the top</Check>
        {site && <Check name="logWork">Add to the work log</Check>}
        <Check name="private">Private: only me and Owners, until I add people</Check>
      </div>
    </ActionForm>
  );
}

export function VersionDialog({ link, context, ...shown }: Shown & { link: LinkView; context: LinkContext }) {
  const [open, setOpen] = useShown(shown);
  return (
    <Dialog open={open} onOpenChange={setOpen} trigger={shown.trigger} title={`New version of ${link.name}`} description={`It becomes v${link.versions + 1}. The older ones stay in the history.`} className="max-w-xl">
      <VersionForm link={link} context={context} onDone={(m) => { setOpen(false); toast.success(m); }} />
    </Dialog>
  );
}

function VersionForm({ link, context, onDone }: { link: LinkView; context: LinkContext; onDone: (message: string) => void }) {
  const [url, setUrl] = useState("");
  const [current, setCurrent] = useState(true);
  const [busy, setBusy] = useState(0);
  const wait = (on: boolean) => setBusy((n) => n + (on ? 1 : -1));
  const look = useLook(url);
  return (
    <ActionForm submit={busy ? "Uploading…" : "Save version"} action={async (s, fd) => (busy ? { error: "Wait until the pictures are uploaded." } : addVersionAction(link.id, s, fd))} onDone={onDone}>
      <div className="space-y-2">
        <Field label="Link of this version"><Input name="url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} required autoFocus placeholder="https://" /></Field>
        <Detected look={look} kind={link.type} />
        {url.trim() === link.url && <Notice tone="warn">This is the address of v{link.version.number}. In Figma, a version has its own link under Version history.</Notice>}
      </div>
      <input type="hidden" name="thumb" value={look.look?.thumb ?? ""} />
      <Field label="What changed?"><Textarea name="note" dir="auto" rows={3} maxLength={2000} placeholder="New header, bigger prices" /></Field>
      <TicketField context={context} siteId={link.siteId ?? ""} />
      <div className="grid grid-cols-2 gap-4"><PictureInput name="before" label="Before (optional)" onBusy={wait} /><PictureInput name="after" label="After (optional)" onBusy={wait} /></div>
      <div className="space-y-2">
        <Check name="makeCurrent" checked={current} onChange={setCurrent}>Make this the current {link.type === "design" ? "design" : "one"}</Check>
        {!current && <Check name="review" defaultChecked>Ask for a review</Check>}
        {link.siteId && <Check name="logWork">Add to the work log</Check>}
      </div>
    </ActionForm>
  );
}

export function EditLinkDialog({ link, context, fixed, ...shown }: Shown & { link: LinkView; context: LinkContext; /** On the page of a site it stays there. */ fixed: boolean }) {
  const [open, setOpen] = useShown(shown);
  const [site, setSite] = useState(link.siteId ?? "");
  const [kind, setKind] = useState(link.type);
  return (
    <Dialog open={open} onOpenChange={setOpen} trigger={shown.trigger} title="Edit link" description="To change its address, add a new version.">
      <ActionForm submit="Save" action={editLinkAction.bind(null, link.id)} onDone={(m) => { setOpen(false); toast.success(m); }}>
        {fixed ? <input type="hidden" name="siteId" value={site} /> : <SiteField context={context} value={site} onChange={setSite} />}
        <Field label="Name"><Input name="name" dir="auto" defaultValue={link.name} maxLength={120} required /></Field>
        <KindField value={kind} onChange={setKind} />
        <AccountField context={context} source={link.source} value={link.sourceAccountId} />
      </ActionForm>
    </Dialog>
  );
}

export function LinkAccessDialog({ link, context, ...shown }: Shown & { link: LinkDetails; context: LinkContext }) {
  const [open, setOpen] = useShown(shown);
  const [closed, setClosed] = useState(link.private);
  return (
    <Dialog open={open} onOpenChange={setOpen} trigger={shown.trigger} title="Who can see this link">
      <ActionForm submit="Save" action={accessAction.bind(null, link.id)} onDone={(m) => { setOpen(false); toast.success(m); }}>
        <Check name="private" checked={closed} onChange={setClosed}>Private: only the people below and Owners</Check>
        {closed ? (
          <>
            <PickList name="person" items={context.people.map((p) => ({ id: p.id, name: p.id === context.me ? `${p.name} (you)` : p.name, hint: "" }))} chosen={link.access.userIds.length || link.access.teamIds.length ? link.access.userIds : [context.me]} search="Name" none={{ chosen: "Nobody is chosen.", found: "Nobody matches." }} className="max-h-52" />
            {context.teams.length > 0 && (
              <fieldset className="space-y-2">
                <legend className="type-label mb-2 text-fg-2">Teams</legend>
                {context.teams.map((t) => <label key={t.id} className="flex items-center gap-2 text-fg-2"><input type="checkbox" name="team" value={t.id} defaultChecked={link.access.teamIds.includes(t.id)} /> {t.name}</label>)}
              </fieldset>
            )}
          </>
        ) : <p className="text-muted">Everyone who sees {link.siteId ? "this site" : "all sites"} and may see links.</p>}
      </ActionForm>
    </Dialog>
  );
}
