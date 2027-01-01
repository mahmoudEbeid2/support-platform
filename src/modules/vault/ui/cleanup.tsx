"use client";

import { Brush, CircleCheck, CircleX, Download, LoaderCircle, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { withPassword } from "@/ui/confirm-password";
import { Dialog } from "@/ui/dialog";
import { formatDate } from "@/ui/format";
import { Badge, Button, Field, Input, Notice, Select, textLink } from "@/ui/kit";
import { toast } from "@/ui/toast";
import { cancelCleanupAction, cleanupFoldersAction, confirmedAction, previewCleanupAction, startCleanupAction } from "../actions";
import { AGES, bytesFreed, DAY_AGES, hasFilter, howText, isForGood, isOpen, MAX_MESSAGES, MB, messagesText, SIZES_MB, sizeText, startsTicked, type CleanFolder, type CleanupMode, type CleanupRules, type CleanupView } from "../cleanup/words";
import { size } from "./usage";

const percent = (v: CleanupView) => (v.total ? Math.min(100, Math.round((v.progress.reduce((n, p) => n + p.next, 0) / v.total) * 100)) : 0);
const wasDone = (v: CleanupView) => v.progress.reduce((n, p) => ({ messages: n.messages + p.messages, bytes: n.bytes + p.bytes }), { messages: 0, bytes: 0 });
export const Check = ({ label, hint, ...p }: { label: ReactNode; hint?: ReactNode } & Omit<React.ComponentProps<"input">, "type">) => (
  <label className="flex items-start gap-2 py-1"><input type="checkbox" {...p} className="mt-1 size-4 shrink-0 accent-brand" /><span className="min-w-0 wrap-anywhere text-fg-2">{label}{hint && <span className="type-hint block text-muted">{hint}</span>}</span></label>
);
export const Waiting = ({ children }: { children: ReactNode }) => <p role="status" className="flex items-center gap-2 text-fg-2"><LoaderCircle size={16} aria-hidden className="animate-spin motion-reduce:animate-none" /> {children}</p>;

/** Next to the usage bar. The work goes on without the window. */
export function CleanUp({ box, last, start, tz }: { box: { id: string; address: string }; last: CleanupView | null; /** Open at once. */ start?: boolean; tz: string }) {
  const [open, setOpen] = useState(!!start);
  const router = useRouter();
  const change = (next: boolean) => {
    setOpen(next);
    // The badge and the usage bar.
    if (!next) router.refresh();
  };
  const running = last?.state === "running";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Dialog open={open} onOpenChange={change} title={`Clean up ${box.address}`} className="max-w-2xl" trigger={<Button variant="secondary"><Brush /> {running ? "See the clean-up" : "Clean up"}</Button>}>
        <Steps box={box} last={last && isOpen(last.state) ? last : null} tz={tz} onClose={() => change(false)} />
      </Dialog>
      {last && !open && <LastBadge last={last} />}
    </div>
  );
}

export function LastBadge({ last: v }: { last: CleanupView }) {
  if (v.state === "running") return <Badge tone="neutral" icon={Brush}>Cleaning up… <span className="num">{percent(v)}%</span></Badge>;
  if (v.state === "done") return <Badge tone="ok" icon={CircleCheck}>Cleaned up: {messagesText(wasDone(v).messages)}</Badge>;
  return v.state === "failed" ? <Badge tone="bad" icon={CircleX}>The clean-up stopped</Badge> : null;
}

function Steps({ box, last, tz, onClose }: { box: { id: string; address: string }; last: CleanupView | null; tz: string; onClose: () => void }) {
  const [id, setId] = useState(last?.id ?? null);
  const [view, setView] = useState(last);
  const load = useCallback(async (cleanupId: string) => {
    const res = await fetch(`/api/mailboxes/cleanups/${cleanupId}`).catch(() => null);
    // Without an answer we ask again. Gone: start from the beginning.
    if (res?.ok) setView((await res.json()) as CleanupView);
    else if (res?.status === 404) {
      setId(null);
      setView(null);
    }
  }, []);
  const moving = !!id && (!view || view.state === "preview" || view.state === "running" || view.copy === "running");
  useEffect(() => {
    if (!id) return;
    const first = setTimeout(() => void load(id), 0);
    const timer = moving ? setInterval(() => void load(id), 2_000) : undefined;
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [id, moving, load]);
  const again = () => {
    setId(null);
    setView(null);
  };
  if (!id) return <Choose box={box} onPreview={setId} />;
  if (!view) return <Waiting>Loading…</Waiting>;
  if (view.state === "preview") return <Looking view={view} onCancelled={again} />;
  if (view.state === "ready") return <Preview view={view} tz={tz} reload={() => load(view.id)} onAgain={again} />;
  if (view.state === "running") return <Running view={view} reload={() => load(view.id)} />;
  return <Result view={view} onAgain={again} onClose={onClose} />;
}

/* ---------- What to clean up ---------- */

export const EMPTY: CleanupRules = { emptySpam: false, emptyTrash: false, olderMonths: null, before: null, largerMb: null, attachments: false, from: "", subject: "", folders: [], skipFlagged: true };

function Choose({ box, onPreview }: { box: { id: string; address: string }; onPreview: (id: string) => void }) {
  const [folders, setFolders] = useState<CleanFolder[] | null>(null);
  const [space, setSpace] = useState<{ usedMb: number | null; limitMb: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  const asked = useRef(false);
  const read = useCallback(() => run(async () => {
    setError(null);
    const r = (await withPassword(() => cleanupFoldersAction(box.id))) as Awaited<ReturnType<typeof cleanupFoldersAction>> | null;
    if (!r?.found) return setError(r?.error ?? "Something went wrong. Try again.");
    setFolders(r.found.folders);
    setSpace(r.found);
  }), [box.id]);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    read();
  }, [read]);
  if (!folders) {
    return error
      ? <div className="space-y-4"><Notice tone="error">{error}</Notice><Button variant="secondary" disabled={pending} onClick={read}>Try again</Button></div>
      : <Waiting>Reading the folders…</Waiting>;
  }
  return <Rules folders={folders} space={space} pending={pending} error={error} onSubmit={(rules) => run(async () => {
    setError(null);
    const r = (await withPassword(() => previewCleanupAction(box.id, rules))) as Awaited<ReturnType<typeof previewCleanupAction>> | null;
    if (r?.id) onPreview(r.id);
    else setError(r?.error ?? "Something went wrong. Try again.");
  })} />;
}

/** Which emails. `many`: also ages in days. `dates`: also one day, which makes no sense for something that comes back. */
export function FilterFields({ r, set, many, dates = true }: { r: CleanupRules; set: (change: Partial<CleanupRules>) => void; many?: boolean; dates?: boolean }) {
  const [age, setAge] = useState(r.before ? "date" : r.olderDays ? `d${r.olderDays}` : r.olderMonths ? `m${r.olderMonths}` : "");
  const [big, setBig] = useState(!r.largerMb ? "" : SIZES_MB.some((mb) => mb === r.largerMb) ? String(r.largerMb) : "custom");
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Older than">
          <Select value={age} onChange={(e) => {
            const [kind, n] = [e.target.value[0], Number(e.target.value.slice(1))];
            setAge(e.target.value);
            set({ olderDays: kind === "d" && n ? n : null, olderMonths: kind === "m" ? n : null, before: null });
          }}>
            <option value="">Any age</option>{many && DAY_AGES.map((d) => <option key={d} value={`d${d}`}>{d} days</option>)}{AGES.map((a) => <option key={a.months} value={`m${a.months}`}>{a.label}</option>)}{dates && <option value="date">A date…</option>}
          </Select>
        </Field>
        {age === "date" && <Field label="Before this day"><Input type="date" required value={r.before ?? ""} onChange={(e) => set({ before: e.target.value || null })} /></Field>}
        <Field label="Larger than">
          <Select value={big} onChange={(e) => {
            setBig(e.target.value);
            set({ largerMb: Number(e.target.value) || null });
          }}>
            <option value="">Any size</option>{SIZES_MB.map((mb) => <option key={mb} value={mb}>{mb} MB</option>)}<option value="custom">Another size…</option>
          </Select>
        </Field>
        {big === "custom" && <Field label="Size in MB"><Input type="number" required min={0.1} max={10_000} step="any" value={r.largerMb ?? ""} onChange={(e) => set({ largerMb: Number(e.target.value) || null })} /></Field>}
        <Field label="From contains"><Input dir="auto" maxLength={200} value={r.from} onChange={(e) => set({ from: e.target.value })} /></Field>
        <Field label="Subject contains"><Input dir="auto" maxLength={200} value={r.subject} onChange={(e) => set({ subject: e.target.value })} /></Field>
      </div>
      <Check label="Only with attachments" checked={r.attachments} onChange={(e) => set({ attachments: e.target.checked })} />
      {(hasFilter(r) || age === "date" || big === "custom") && <p className="type-hint text-muted">An email has to fit everything you choose here.</p>}
    </>
  );
}

export function Rules({ folders, space, pending, error, onSubmit }: { folders: CleanFolder[]; space: { usedMb: number | null; limitMb: number | null } | null; pending: boolean; error: string | null; onSubmit: (rules: CleanupRules) => void }) {
  const has = (role: CleanFolder["role"]) => folders.some((f) => f.role === role);
  const [r, setR] = useState<CleanupRules>(() => ({ ...EMPTY, folders: folders.filter(startsTicked).map((f) => f.path) }));
  const set = (change: Partial<CleanupRules>) => setR((now) => ({ ...now, ...change }));
  const names = (role: CleanFolder["role"]) => folders.filter((f) => f.role === role).map((f) => f.name).join(", ");
  const filtered = hasFilter(r);
  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pending) onSubmit(r);
      }}
    >
      {space?.usedMb != null && <p className="text-fg-2">Used now: <span className="num">{size(space.usedMb)}</span>{space.limitMb ? <> of <span className="num">{size(space.limitMb)}</span></> : null}</p>}
      <fieldset>
        <legend className="type-label text-fg">Empty these, for good</legend>
        <Check label="Spam" hint={has("junk") ? names("junk") : "This mailbox has no spam folder"} disabled={!has("junk")} checked={r.emptySpam} onChange={(e) => set({ emptySpam: e.target.checked })} />
        <Check label="Trash" hint={has("trash") ? names("trash") : "This mailbox has no trash folder"} disabled={!has("trash")} checked={r.emptyTrash} onChange={(e) => set({ emptyTrash: e.target.checked })} />
      </fieldset>
      <fieldset className="space-y-3">
        <legend className="type-label text-fg">And in the other folders, emails that are</legend>
        <FilterFields r={r} set={set} />
      </fieldset>
      <details open={filtered || undefined}>
        <summary className="type-label w-fit rounded-control text-muted">Folders to look in <span className="num">{r.folders.length}</span></summary>
        <div className="mt-2 grid max-h-56 gap-x-4 overflow-y-auto sm:grid-cols-2">
          {folders.map((f) => <Check key={f.path} label={f.name} hint={f.role === "drafts" ? "Drafts are never touched" : f.role === "junk" || f.role === "trash" ? "Deleted for good from here" : undefined} disabled={f.role === "drafts"} checked={r.folders.includes(f.path)} onChange={(e) => set({ folders: e.target.checked ? [...r.folders, f.path] : r.folders.filter((p) => p !== f.path) })} />)}
        </div>
      </details>
      <Check label="Keep starred emails" hint="Also in the spam and the trash" checked={r.skipFlagged} onChange={(e) => set({ skipFlagged: e.target.checked })} />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex flex-wrap items-center gap-3"><Button type="submit" disabled={pending}>{pending ? "Starting…" : "Preview"}</Button><span className="type-hint text-muted">Nothing is changed yet.</span></div>
    </form>
  );
}

function Looking({ view, onCancelled }: { view: CleanupView; onCancelled: () => void }) {
  const [pending, run] = useTransition();
  return (
    <div className="space-y-4">
      <Waiting>Counting the emails…</Waiting>
      <p className="type-hint text-muted">{view.what}. A big mailbox can take some minutes. Nothing is changed.</p>
      <Button variant="secondary" disabled={pending} onClick={() => run(async () => {
        await cancelCleanupAction(view.id);
        onCancelled();
      })}>Cancel</Button>
    </div>
  );
}

/* ---------- What was found ---------- */

export function Preview({ view: v, tz, reload, onAgain }: { view: CleanupView; tz: string; reload: () => Promise<void>; onAgain: () => void }) {
  const found = v.found!;
  const movable = !!found.trash;
  const onlyGone = found.folders.every((f) => isForGood(f.role, "trash"));
  const [mode, setMode] = useState<CleanupMode>(movable || onlyGone ? "trash" : "delete");
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  const day = (d: string | null) => (d ? formatDate(d, tz, false) : "–");
  const bytes = found.folders.reduce((n, f) => n + f.bytes, 0);
  const freed = bytesFreed(found.folders, mode);
  const after = v.usedMb === null ? null : Math.max(0, v.usedMb - freed / MB);
  const copy = () => run(async () => {
    setError(null);
    const r = await withPassword(confirmedAction);
    if (r?.error) return setError(r.error);
    const a = document.createElement("a");
    a.href = `/api/mailboxes/cleanups/${v.id}/copy`;
    a.download = "";
    a.click();
    setTimeout(() => void reload(), 1_500);
  });
  const notes = found.notes.length > 0 && <ul className="type-hint list-disc ps-5 text-warn-text">{found.notes.map((n) => <li key={n} className="wrap-anywhere">{n}</li>)}</ul>;
  if (!v.total) return <div className="space-y-4"><Notice tone="ok" title="Nothing to clean up">No email fits: {v.what}.</Notice>{notes}<Button variant="secondary" onClick={onAgain}>Choose something else</Button></div>;
  return (
    <div className="space-y-5">
      <div>
        <p className="type-heading"><span className="num">{messagesText(v.total)}</span>, <span className="num">{sizeText(bytes)}</span></p>
        <p className="type-hint text-muted">{v.what}. Nothing is changed yet.</p>
      </div>
      {found.more && <Notice tone="warn" title={`More than ${MAX_MESSAGES.toLocaleString("en")} emails fit`}>This run takes the first {MAX_MESSAGES.toLocaleString("en")}. Start another one for the rest when it is done.</Notice>}
      {notes}
      <ul className="divide-y divide-line rounded-control border border-line">
        {found.folders.map((f) => (
          <li key={f.path} className="p-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><span className="type-label wrap-anywhere text-fg">{f.name}</span><span className="text-fg-2"><span className="num">{messagesText(f.messages)}</span> · <span className="num">{sizeText(f.bytes)}</span></span></div>
            <p className="type-hint text-muted">From {day(f.oldest)} to {day(f.newest)} · {isForGood(f.role, mode) ? "deleted for good" : "moved to Trash"}</p>
            {f.sample.length > 0 && (
              <details className="mt-1">
                <summary className={`${textLink} type-hint w-fit rounded-control`}>{f.sample.length < f.messages ? `See the newest ${f.sample.length}` : "See them"}</summary>
                <ul className="mt-2 max-h-64 space-y-2 overflow-y-auto">{f.sample.map((m, i) => <li key={i} className="type-hint"><p dir="auto" className="wrap-anywhere text-fg-2">{m.subject || "(no subject)"}</p><p className="wrap-anywhere text-muted"><bdi>{m.from || "Unknown"}</bdi> · {day(m.date)} · <span className="num">{sizeText(m.bytes)}</span></p></li>)}</ul>
              </details>
            )}
          </li>
        ))}
      </ul>
      {!onlyGone && (
        <fieldset className="space-y-1">
          <legend className="type-label text-fg">What to do with them</legend>
          {([["trash", "Move to Trash", "You can still get them back from there. What is in Spam and Trash is deleted for good."], ["delete", "Delete permanently", "Nobody can get them back."]] as const).map(([value, label, hint]) => (
            <label key={value} className="flex items-start gap-2 py-1"><input type="radio" name="mode" value={value} checked={mode === value} disabled={value === "trash" && !movable} onChange={() => setMode(value)} className="mt-1 size-4 accent-brand" /><span className="text-fg-2">{label}<span className="type-hint block text-muted">{value === "trash" && !movable ? "This mailbox has no trash folder." : hint}</span></span></label>
          ))}
        </fieldset>
      )}
      <div className="rounded-control border border-line bg-surface-2 p-3 text-fg-2">
        {after === null ? <p>Frees about <span className="num">{sizeText(freed)}</span>. The mail server doesn&apos;t say how full the mailbox is.</p> : <p>Used now <span className="num">{size(v.usedMb!)}</span> → after it about <span className="num">{size(after)}</span>{v.limitMb ? <> of <span className="num">{size(v.limitMb)}</span></> : null}</p>}
        {freed < bytes && <p className="type-hint text-muted">What is moved to Trash still takes space until the trash is emptied.</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" disabled={pending || v.copy === "running"} onClick={copy}><Download /> {v.copy === "running" ? "Downloading…" : "Download a copy first"}</Button>
        <span className="type-hint text-muted">{v.copy === "done" ? "The copy is downloaded." : v.copy === "failed" ? "The last download stopped. It isn't complete." : "Optional: a zip with .mbox files. We don't keep it."}</span>
      </div>
      {mode === "delete" && <Field label={`Type ${v.address} to confirm`}><Input value={typed} autoComplete="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} /></Field>}
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex flex-wrap gap-2">
        <Button variant={mode === "delete" ? "danger" : "primary"} disabled={pending || v.copy === "running" || (mode === "delete" && typed.trim().toLowerCase() !== v.address)} onClick={() => run(async () => {
          setError(null);
          const r = await withPassword(() => startCleanupAction(v.id, mode, typed));
          if (r?.error) setError(r.error);
          await reload();
        })}>{pending ? "Working…" : onlyGone || mode === "delete" ? `Delete ${messagesText(v.total)}` : `Clean up ${messagesText(v.total)}`}</Button>
        <Button variant="ghost" disabled={pending} onClick={onAgain}>Change what to clean up</Button>
      </div>
    </div>
  );
}

/* ---------- While it works, and after ---------- */

export function Running({ view: v, reload }: { view: CleanupView; reload: () => Promise<void> }) {
  const [pending, run] = useTransition();
  const done = wasDone(v);
  return (
    <div className="space-y-4">
      <Waiting>{v.stopping ? "Stopping…" : v.waiting ? "The mail server didn't answer. It goes on in some minutes." : "Cleaning up…"}</Waiting>
      <div role="progressbar" aria-label="Clean-up" aria-valuenow={percent(v)} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-brand" style={{ width: `${percent(v)}%` }} /></div>
      <p className="text-fg-2"><span className="num">{percent(v)}%</span> · {messagesText(done.messages)} of <span className="num">{v.total.toLocaleString("en")}</span>, <span className="num">{sizeText(done.bytes)}</span></p>
      <p className="type-hint text-muted">{v.what}. Started by {v.who}. You can close this window, it goes on without it.</p>
      <Button variant="secondary" disabled={pending || v.stopping} onClick={() => run(async () => {
        const r = await cancelCleanupAction(v.id);
        if (r?.error) toast.error(r.error);
        await reload();
      })}>Stop</Button>
    </div>
  );
}

export function Result({ view: v, onAgain, onClose }: { view: CleanupView; onAgain: () => void; onClose: () => void }) {
  const done = wasDone(v);
  const folders = (v.found?.folders ?? []).flatMap((f) => {
    const p = v.progress.find((x) => x.path === f.path);
    return p ? [{ ...f, messages: p.messages, bytes: p.bytes, error: p.error }] : [];
  });
  const problems = folders.filter((f) => f.error);
  const freed = v.mode ? bytesFreed(folders, v.mode) : 0;
  return (
    <div className="space-y-4">
      {v.state === "failed" ? <Notice tone="error" title={v.mode ? "The clean-up stopped" : "The preview didn't work"}>{v.error ?? "Try again."}</Notice>
        : v.state === "expired" ? <Notice tone="warn" title="This preview is too old">Make a new one: the mailbox may have changed.</Notice>
        : v.state === "cancelled" ? <Notice tone="warn" title="Stopped">{done.messages ? "What was done before stays done." : "Nothing was changed."}</Notice>
        : <Notice tone={problems.length ? "warn" : "ok"} title={problems.length ? "Done, but not everywhere" : "Done"}>{v.what}</Notice>}
      {v.mode && (
        <>
          <p className="text-fg-2"><span className="num">{messagesText(done.messages)}</span>, <span className="num">{sizeText(done.bytes)}</span>{done.messages > 0 && ` ${howText(folders, v.mode)}`}. Space freed: <span className="num">{sizeText(freed)}</span>.</p>
          {v.usedAfterMb !== null && <p className="text-fg-2">{v.usedMb !== null && <>Used before <span className="num">{size(v.usedMb)}</span>, now </>}<span className="num">{size(v.usedAfterMb)}</span>{v.limitMb ? <> of <span className="num">{size(v.limitMb)}</span></> : null}</p>}
          <ul className="space-y-1">{folders.map((f) => <li key={f.path} className="flex items-start gap-2 text-fg-2">{f.error ? <TriangleAlert size={16} aria-hidden className="mt-0.5 shrink-0 text-warn-text" /> : <CircleCheck size={16} aria-hidden className="mt-0.5 shrink-0 text-ok-text" />}<span className="min-w-0 wrap-anywhere">{f.name}: <span className="num">{messagesText(f.messages)}</span>{f.error && <span className="type-hint block text-warn-text">{f.error}</span>}</span></li>)}</ul>
          {freed < done.bytes && <p className="type-hint text-muted">What was moved to Trash still takes space. Empty the trash to get it back.</p>}
        </>
      )}
      <div className="flex flex-wrap gap-2"><Button onClick={onClose}>Close</Button><Button variant="secondary" onClick={onAgain}>Clean up more</Button></div>
    </div>
  );
}
