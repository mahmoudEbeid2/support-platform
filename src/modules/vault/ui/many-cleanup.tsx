"use client";

import { Brush, CircleCheck, CircleX, Download, LoaderCircle, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import { withPassword } from "@/ui/confirm-password";
import { Dialog } from "@/ui/dialog";
import { formatDate } from "@/ui/format";
import { Button, Field, Input, Notice, Table } from "@/ui/kit";
import { Segmented } from "@/ui/segmented";
import { toast } from "@/ui/toast";
import { cancelRunAction, chooseCopiesAction, previewRunAction, startRunAction } from "../actions";
import { DELETE_ALL, mailboxesText, noTrash, problemOf, summaryText, totals, totalsText, type RunRow, type RunView, type Scope, type Skipped } from "../cleanup/many";
import { hasFilter, MAX_MESSAGES, MB, messagesText, sizeText, type CleanupMode, type CleanupRules, type FolderRole } from "../cleanup/words";
import { Check, EMPTY, FilterFields, Waiting } from "./cleanup";
import { size } from "./usage";

export interface SiteBoxes { id: string; name: string; count: number }
const WRONG = "Something went wrong. Try again.";

/** All mailboxes of one site, or of several. The work goes on without the window. */
export function ManyCleanUp({ site, sites = [], openId, tz }: { site?: SiteBoxes; sites?: SiteBoxes[]; /** The one they have open already. */ openId: string | null; tz: string }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const change = (next: boolean) => {
    setOpen(next);
    if (!next) router.refresh();
  };
  return (
    <Dialog open={open} onOpenChange={change} title={site ? `Clean up all mailboxes of ${site.name}` : "Clean up mailboxes"} className="max-w-4xl" trigger={<Button variant="secondary"><Brush /> {openId ? "See the clean-up" : site ? "Clean up all mailboxes" : "Clean up mailboxes"}</Button>}>
      <Steps site={site} sites={sites} openId={openId} tz={tz} onClose={() => change(false)} />
    </Dialog>
  );
}

function Steps({ site, sites, openId, tz, onClose }: { site?: SiteBoxes; sites: SiteBoxes[]; openId: string | null; tz: string; onClose: () => void }) {
  const [id, setId] = useState(openId);
  const [view, setView] = useState<RunView | null>(null);
  const again = () => {
    setId(null);
    setView(null);
  };
  const load = useCallback(async (runId: string) => {
    const res = await fetch(`/api/mailboxes/runs/${runId}`).catch(() => null);
    if (res?.ok) setView((await res.json()) as RunView);
    else if (res?.status === 404) again();
  }, []);
  const moving = !!id && (!view || view.state === "preview" || view.state === "running" || view.copy === "running");
  useEffect(() => {
    if (!id) return;
    const first = setTimeout(() => void load(id), 0);
    const timer = moving ? setInterval(() => void load(id), 3_000) : undefined;
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [id, moving, load]);
  if (!id) return <Choose site={site} sites={sites} onPreview={setId} />;
  if (!view) return <Waiting>Loading…</Waiting>;
  if (view.state === "preview") return <Looking view={view} onCancelled={again} />;
  if (view.state === "ready") return <RunPreview view={view} tz={tz} reload={() => load(view.id)} onAgain={again} />;
  if (view.state === "running") return <RunRunning view={view} reload={() => load(view.id)} />;
  return <RunResult view={view} onAgain={again} onClose={onClose} />;
}

/* ---------- What to clean up ---------- */

const ROLES: { role: FolderRole; label: string; hint?: string }[] = [
  { role: "inbox", label: "Inbox" }, { role: "other", label: "Other folders" }, { role: "junk", label: "Spam", hint: "Deleted for good from here" }, { role: "trash", label: "Trash", hint: "Deleted for good from here" }, { role: "sent", label: "Sent" }, { role: "archive", label: "Archive" },
];

/** The same filters as for one mailbox, with kinds of folders. Also for a policy. */
export function ManyRules({ r, set, dates }: { r: CleanupRules; set: (change: Partial<CleanupRules>) => void; dates?: boolean }) {
  const roles = r.roles ?? [];
  return (
    <>
      <fieldset>
        <legend className="type-label text-fg">Empty these, for good</legend>
        <Check label="Spam" checked={r.emptySpam} onChange={(e) => set({ emptySpam: e.target.checked })} />
        <Check label="Trash" checked={r.emptyTrash} onChange={(e) => set({ emptyTrash: e.target.checked })} />
      </fieldset>
      <fieldset className="space-y-3">
        <legend className="type-label text-fg">And in the folders below, emails that are</legend>
        <FilterFields r={r} set={set} many dates={dates} />
      </fieldset>
      {hasFilter(r) && (
        <fieldset>
          <legend className="type-label text-fg">Folders to look in</legend>
          <div className="grid gap-x-4 sm:grid-cols-3">
            {ROLES.map((f) => <Check key={f.role} label={f.label} hint={f.hint} checked={roles.includes(f.role)} onChange={(e) => set({ roles: e.target.checked ? [...roles, f.role] : roles.filter((x) => x !== f.role) })} />)}
          </div>
          <p className="type-hint text-muted">Drafts are never touched.</p>
        </fieldset>
      )}
      <Check label="Keep starred emails" hint="Also in the spam and the trash" checked={r.skipFlagged} onChange={(e) => set({ skipFlagged: e.target.checked })} />
    </>
  );
}

/** All sites, or the ones that are ticked. */
export function SitePicker({ sites, scope, onChange }: { sites: SiteBoxes[]; scope: Scope; onChange: (s: Scope) => void }) {
  const ids = scope.kind === "sites" ? scope.ids : [];
  return (
    <div className="space-y-2">
      <Segmented label="Which sites" value={scope.kind === "all" ? "all" : "sites"} onChange={(v) => onChange(v === "all" ? { kind: "all" } : { kind: "sites", ids: [] })} options={[{ value: "all", label: "All sites" }, { value: "sites", label: "Some sites" }]} />
      {scope.kind === "sites" && <div className="grid max-h-48 gap-x-4 overflow-y-auto sm:grid-cols-2">{sites.map((s) => <Check key={s.id} label={s.name} hint={mailboxesText(s.count)} checked={ids.includes(s.id)} onChange={(e) => onChange({ kind: "sites", ids: e.target.checked ? [...ids, s.id] : ids.filter((x) => x !== s.id) })} />)}</div>}
    </div>
  );
}

function Choose({ site, sites, onPreview }: { site?: SiteBoxes; sites: SiteBoxes[]; onPreview: (id: string) => void }) {
  const [scope, setScope] = useState<Scope>(site ? { kind: "sites", ids: [site.id] } : { kind: "all" });
  const [r, setR] = useState<CleanupRules>({ ...EMPTY, roles: ["inbox", "other", "junk", "trash"] });
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        run(async () => {
          setError(null);
          const res = (await withPassword(() => previewRunAction(scope, r))) as Awaited<ReturnType<typeof previewRunAction>> | null;
          if (res?.id) onPreview(res.id);
          else setError(res?.error ?? WRONG);
        });
      }}
    >
      {site ? <p className="text-fg-2">{mailboxesText(site.count)}. You can leave some out after the preview.</p> : <SitePicker sites={sites} scope={scope} onChange={setScope} />}
      <ManyRules r={r} set={(change) => setR((now) => ({ ...now, ...change }))} />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex flex-wrap items-center gap-3"><Button type="submit" disabled={pending}>{pending ? "Starting…" : "Preview"}</Button><span className="type-hint text-muted">Nothing is changed yet.</span></div>
    </form>
  );
}

const Bar = ({ percent, label }: { percent: number; label: string }) => <div role="progressbar" aria-label={label} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-brand" style={{ width: `${percent}%` }} /></div>;

export function Looking({ view: v, onCancelled }: { view: RunView; onCancelled: () => void }) {
  const [pending, run] = useTransition();
  const seen = v.rows.filter((x) => x.state !== "preview").length;
  return (
    <div className="space-y-4">
      <Waiting>Counting the emails… <span className="num">{seen}</span> of {mailboxesText(v.rows.length)}</Waiting>
      <Bar label="Preview" percent={v.rows.length ? Math.round((seen / v.rows.length) * 100) : 100} />
      <p className="type-hint text-muted">{v.what}. One mailbox at a time on each mail server, so this can take a while. You can close this window and come back. Nothing is changed.</p>
      <Button variant="secondary" disabled={pending} onClick={() => run(async () => {
        const res = await cancelRunAction(v.id);
        if (res?.error) toast.error(res.error);
        onCancelled();
      })}>Cancel</Button>
    </div>
  );
}

/** With the reason, by site. */
export const SkippedList = ({ skipped }: { skipped: Skipped[] }) => skipped.length > 0 && (
  <details>
    <summary className="type-label w-fit rounded-control text-warn-text">Skipped: {mailboxesText(skipped.length)}</summary>
    <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto">{skipped.map((s) => <li key={s.mailboxId} className="wrap-anywhere text-fg-2">{s.address} <span className="type-hint text-muted">· {s.site} · {s.why}</span></li>)}</ul>
  </details>
);

/* ---------- What was found ---------- */

export function RunPreview({ view: v, tz, reload, onAgain }: { view: RunView; tz: string; reload: () => Promise<void>; onAgain: () => void }) {
  const [off, setOff] = useState<string[]>([]);
  const [mode, setMode] = useState<CleanupMode>("trash");
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  const some = v.rows.filter((x) => x.messages);
  const none = v.rows.length - some.length;
  const can = some.filter((x) => !noTrash(x, mode));
  const chosen = can.filter((x) => !off.includes(x.id));
  const t = totals(chosen, mode);
  const more = some.filter((x) => x.more).length;
  const after = (x: RunRow) => (x.usedMb === null ? null : Math.max(0, x.usedMb - totals([x], mode).freed / MB));
  const copy = () => run(async () => {
    setError(null);
    const res = await withPassword(() => chooseCopiesAction(v.id, off));
    if (res?.error) return setError(res.error);
    const a = document.createElement("a");
    a.href = `/api/mailboxes/runs/${v.id}/copy`;
    a.download = "";
    a.click();
    setTimeout(() => void reload(), 1_500);
  });
  if (!some.length) return <div className="space-y-4"><Notice tone={v.skipped.length ? "warn" : "ok"} title="Nothing to clean up">No email fits: {v.what}.</Notice><SkippedList skipped={v.skipped} /><Button variant="secondary" onClick={onAgain}>Choose something else</Button></div>;
  return (
    <div className="space-y-5">
      <div>
        <p className="type-heading num">{totalsText(t)}</p>
        <p className="type-hint text-muted">{v.what}. Nothing is changed yet.{none > 0 && ` ${mailboxesText(none)} had nothing that fits.`}</p>
      </div>
      {more > 0 && <Notice tone="warn" title={`${mailboxesText(more)} had more than ${MAX_MESSAGES.toLocaleString("en")} emails that fit`}>This run takes the first {MAX_MESSAGES.toLocaleString("en")} of each. Start another one for the rest when it is done.</Notice>}
      <SkippedList skipped={v.skipped} />
      <div className="max-h-[50dvh] overflow-y-auto">
        <Table head={["Mailbox", "Messages", "Size", { label: "Oldest", className: "max-sm:hidden" }, { label: "Used", className: "max-sm:hidden" }]}>
          {some.map((x) => {
            const left = after(x);
            const stuck = noTrash(x, mode);
            return (
              <tr key={x.id}>
                <td className="min-w-44"><Check label={x.address} hint={stuck ? `${x.site} · has no trash folder to move emails to` : x.site} disabled={stuck} checked={!stuck && !off.includes(x.id)} onChange={(e) => setOff(e.target.checked ? off.filter((y) => y !== x.id) : [...off, x.id])} />{problemOf(x) && <p className="type-hint ps-6 wrap-anywhere text-warn-text">{problemOf(x)}</p>}</td>
                <td className="num">{x.messages.toLocaleString("en")}</td>
                <td className="num whitespace-nowrap">{sizeText(x.bytes)}</td>
                <td className="num whitespace-nowrap max-sm:hidden">{x.oldest ? formatDate(x.oldest, tz, false) : "–"}</td>
                <td className="num whitespace-nowrap text-muted max-sm:hidden">{left === null ? "–" : `${size(x.usedMb!)} → ${size(left)}`}</td>
              </tr>
            );
          })}
        </Table>
      </div>
      <fieldset className="space-y-1">
        <legend className="type-label text-fg">What to do with them</legend>
        {([["trash", "Move to Trash", "You can still get them back from there. What is in Spam and Trash is deleted for good."], ["delete", "Delete permanently", "Nobody can get them back."]] as const).map(([value, label, hint]) => (
          <label key={value} className="flex items-start gap-2 py-1"><input type="radio" name="mode" value={value} checked={mode === value} onChange={() => setMode(value)} className="mt-1 size-4 accent-brand" /><span className="text-fg-2">{label}<span className="type-hint block text-muted">{hint}</span></span></label>
        ))}
      </fieldset>
      <div className="rounded-control border border-line bg-surface-2 p-3 text-fg-2">
        <p>Frees about <span className="num">{sizeText(t.freed)}</span>.</p>
        {t.freed < t.bytes && <p className="type-hint text-muted">What is moved to Trash still takes space until the trash is emptied.</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" disabled={pending || v.copy === "running" || !chosen.length} onClick={copy}><Download /> {v.copy === "running" ? "Downloading…" : "Download copies first"}</Button>
        <span className="type-hint text-muted">{v.copy === "done" ? "The copies are downloaded." : v.copy === "failed" ? "The last download stopped. It isn't complete." : "Optional: one zip with an .mbox file for each mailbox. We don't keep it."}</span>
      </div>
      {mode === "delete" && <Field label={`Type ${DELETE_ALL} to confirm`}><Input value={typed} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} /></Field>}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Button variant={mode === "delete" ? "danger" : "primary"} disabled={pending || v.copy === "running" || !chosen.length || (mode === "delete" && typed.trim() !== DELETE_ALL)} onClick={() => run(async () => {
          setError(null);
          const res = await withPassword(() => startRunAction(v.id, { mode, typed, off }));
          if (res?.error) setError(res.error);
          await reload();
        })}>{pending ? "Working…" : `${mode === "delete" ? "Delete" : "Clean up"} ${messagesText(t.messages)}`}</Button>
        <Button variant="ghost" disabled={pending} onClick={onAgain}>Change what to clean up</Button>
      </div>
    </div>
  );
}

/* ---------- While it works, and after ---------- */

const rowState = (x: RunRow) =>
  x.state === "running" ? (x.waiting ? "The server didn't answer. It goes on in some minutes." : x.done.next || x.done.messages ? "Working…" : "Waits for its turn")
    : x.state === "failed" ? "Stopped" : x.state === "cancelled" ? "Stopped by hand" : x.messages ? "Done" : "Nothing to clean up";

/** One line for each mailbox: how far it is, or how it ended. */
export function RunRows({ rows }: { rows: RunRow[] }) {
  return (
    <ul className="max-h-[45dvh] divide-y divide-line overflow-y-auto rounded-control border border-line">
      {rows.map((x) => {
        const problem = problemOf(x);
        const Icon = x.state === "running" ? LoaderCircle : x.state === "failed" ? CircleX : problem || x.state === "cancelled" ? TriangleAlert : CircleCheck;
        return (
          <li key={x.id} className="flex items-start gap-2 p-3">
            <Icon size={16} aria-hidden className={`mt-0.5 shrink-0 ${x.state === "running" ? "text-muted" : x.state === "failed" ? "text-bad-text" : problem || x.state === "cancelled" ? "text-warn-text" : "text-ok-text"}`} />
            <div className="min-w-0 flex-1">
              <p className="wrap-anywhere text-fg-2">{x.address} <span className="type-hint text-muted">· {x.site}</span></p>
              <p className="type-hint text-muted">{rowState(x)}{x.messages > 0 && x.begun && <> · <span className="num">{x.done.messages.toLocaleString("en")} of {messagesText(x.messages)}, {sizeText(x.done.bytes)}</span></>}{!x.begun && x.messages > 0 && <> · <span className="num">{messagesText(x.messages)}, {sizeText(x.bytes)}</span></>}{x.usedAfterMb !== null && <> · now <span className="num">{size(x.usedAfterMb)}</span> used</>}</p>
              {problem && <p className="type-hint wrap-anywhere text-warn-text">{problem}</p>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function RunRunning({ view: v, reload }: { view: RunView; reload?: () => Promise<void> }) {
  const [pending, run] = useTransition();
  const [total, next, done, bytes] = [v.rows.reduce((n, x) => n + x.messages, 0), v.rows.reduce((n, x) => n + (x.state === "running" ? x.done.next : x.messages), 0), v.rows.reduce((n, x) => n + x.done.messages, 0), v.rows.reduce((n, x) => n + x.done.bytes, 0)];
  const percent = total ? Math.min(100, Math.round((next / total) * 100)) : 100;
  const router = useRouter();
  return (
    <div className="space-y-4">
      <Waiting>{v.stopping ? "Stopping…" : "Cleaning up…"}</Waiting>
      <Bar label="Clean-up" percent={percent} />
      <p className="text-fg-2"><span className="num">{percent}%</span> · {messagesText(done)} of <span className="num">{total.toLocaleString("en")}</span>, <span className="num">{sizeText(bytes)}</span></p>
      <p className="type-hint text-muted">{v.what}. Started by {v.who}. You can close this window, it goes on without it.</p>
      <RunRows rows={v.rows} />
      <SkippedList skipped={v.skipped} />
      <Button variant="secondary" disabled={pending || v.stopping} onClick={() => run(async () => {
        const res = await cancelRunAction(v.id);
        if (res?.error) toast.error(res.error);
        await (reload ? reload() : router.refresh());
      })}>Stop</Button>
    </div>
  );
}

export function RunResult({ view: v, onAgain, onClose }: { view: RunView; onAgain: () => void; onClose: () => void }) {
  const s = v.summary;
  const problems = v.rows.filter(problemOf).length;
  return (
    <div className="space-y-4">
      {v.state === "expired" ? <Notice tone="warn" title="This preview is too old">Make a new one: the mailboxes may have changed.</Notice>
        : v.state === "cancelled" ? <Notice tone="warn" title="Stopped">{s?.messages ? "What was done before stays done." : "Nothing was changed."}</Notice>
        : v.state === "failed" ? <Notice tone="error" title="It didn't run">{v.error ?? WRONG}</Notice>
        : <Notice tone={problems ? "warn" : "ok"} title={problems ? "Done, but not everywhere" : "Done"}>{v.what}</Notice>}
      {s && (
        <>
          <p className="type-heading num">{summaryText(s, v.dry)}</p>
          {s.freed < s.bytes && <p className="type-hint text-muted">What was moved to Trash ({sizeText(s.bytes - s.freed)}) still takes space. Empty the trash to get it back.</p>}
          <RunRows rows={v.rows} />
          <SkippedList skipped={v.skipped} />
        </>
      )}
      <div className="flex flex-wrap gap-2"><Button onClick={onClose}>Close</Button><Button variant="secondary" onClick={onAgain}>Clean up more</Button></div>
    </div>
  );
}
