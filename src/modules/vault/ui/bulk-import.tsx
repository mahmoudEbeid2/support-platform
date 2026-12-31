"use client";

import { CircleAlert, CircleCheck, CircleDashed, CirclePlus, CircleX, Copy, Eye, EyeOff, FileUp, Import, Pencil, PlugZap } from "lucide-react";
import Link from "next/link";
import { memo, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Dialog } from "@/ui/dialog";
import { Badge, Button, Field, Input, Notice, Numbers, Select, Table, Textarea, textLink } from "@/ui/kit";
import { bulkImportAction, planImportAction, testImportAction } from "../actions";
import { ACCEPT, openFile } from "../import/file";
import { COLUMN_LABELS, COLUMNS, fromSheet, isMapped, MAX_BYTES, MAX_ROWS, readRows, readText, type Column, type FoundMailbox, type Read, type Sheet } from "../import/read";
import { domainOf, failed, isGoing, merge, rowProblem, rowState, settings, toRows, type Row } from "../import/rows";
import type { Imported, Plan, Target } from "../import/service";
import { loginText, loginWorks } from "../login/words";

type Step =
  | { at: "input" }
  | { at: "sheets"; sheets: { name: string; rows: string[][] }[] }
  | { at: "columns"; sheet: Sheet }
  | { at: "review"; rows: Row[]; plan: Plan }
  | { at: "done"; result: Imported; skipped: number };

const EXAMPLE = "Username: info@example.com\nPassword: …\nIncoming Server: mail.example.com\nOutgoing Server: mail.example.com\n\nor one on each line:\nsales@example.com password";
const plural = (n: number, word: string) => `${n.toLocaleString("en")} ${word}${n === 1 ? "" : word.endsWith("x") ? "es" : "s"}`;

/** Many mailboxes at once. `siteId`: from the page of a site. `companies`: who runs the email of each site, to guess its servers. */
export function BulkImport({ siteId, companies, problem }: { siteId?: string; companies: Record<string, string>; problem: string | null }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open} onOpenChange={(next) => { if (next || !busy) setOpen(next); }} title="Import mailboxes" className="max-w-6xl"
      description="The text or file is read in your browser and is never uploaded or kept. Nothing is saved before you check the list."
      trigger={<Button variant="secondary"><Import /> {siteId ? "Import" : "Import mailboxes"}</Button>}
    >
      {/* It is taken away when the dialog closes, and the passwords with it. */}
      {problem ? <Notice tone="warn" title="The vault isn't set up">{problem}</Notice> : <Steps siteId={siteId} companies={companies} onBusy={setBusy} onClose={() => setOpen(false)} />}
    </Dialog>
  );
}

function Steps({ siteId, companies, onBusy, onClose }: { siteId?: string; companies: Record<string, string>; onBusy: (busy: boolean) => void; onClose: () => void }) {
  const [step, setStep] = useState<Step>({ at: "input" });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const fail = (err: unknown) => setError(err instanceof Error && err.name === "UserError" ? err.message : "This couldn't be read. Try to copy the text and paste it.");

  const review = async (found: FoundMailbox[]) => {
    const list = merge(found);
    if (!list.length) return setError("We found no mailbox in it.");
    if (list.length > MAX_ROWS) return setError(`There are ${list.length.toLocaleString("en")} mailboxes. Import at most ${MAX_ROWS.toLocaleString("en")} at a time.`);
    const { plan, error: why } = await planImportAction(list.map((m) => m.address));
    if (!plan) return setError(why ?? "Something went wrong. Try again.");
    setStep({ at: "review", rows: toRows(list, plan, siteId), plan });
  };
  const go = async (read: Read | null) => {
    if (!read) setError("We found no mailbox in it. Each one needs an email address and a password.");
    else if ("sheet" in read) setStep({ at: "columns", sheet: read.sheet });
    else await review(read.mailboxes);
  };
  const run = (work: () => Promise<void>) => start(async () => {
    setError(null);
    try {
      await work();
    } catch (err) {
      fail(err);
    }
  });
  const again = () => { setError(null); setStep({ at: "input" }); };

  return (
    <div className="space-y-4">
      {error && <Notice tone="error">{error}</Notice>}
      {step.at === "input" && <Start pending={pending} onText={(text) => run(() => go(readText(text)))} onFile={(file) => run(async () => {
        if (file.size > MAX_BYTES) return setError("The file is larger than 2 MB. Split it into smaller ones.");
        const opened = await openFile(file.name, await file.arrayBuffer());
        if ("text" in opened) await go(readText(opened.text));
        else if (opened.sheets.length > 1) setStep({ at: "sheets", sheets: opened.sheets });
        else await go(readRows(opened.sheets[0]!.rows));
      })} />}
      {step.at === "sheets" && (
        <div className="space-y-3">
          <p>Which sheet has the mailboxes?</p>
          <div className="flex flex-wrap gap-2">{step.sheets.map((s) => <Button key={s.name} variant="secondary" disabled={pending} onClick={() => run(() => go(readRows(s.rows)))}>{s.name} <span className="num text-hint">{s.rows.length}</span></Button>)}</div>
          <Button variant="ghost" onClick={again}>Start again</Button>
        </div>
      )}
      {step.at === "columns" && <Columns start={step.sheet} pending={pending} onBack={again} onDone={(sheet) => run(() => review(fromSheet(sheet)))} />}
      {step.at === "review" && <Review start={step.rows} plan={step.plan} companies={companies} onBusy={onBusy} onBack={again} onDone={(result, skipped) => setStep({ at: "done", result, skipped })} />}
      {step.at === "done" && <Done result={step.result} skipped={step.skipped} onClose={onClose} />}
    </div>
  );
}

function Start({ pending, onText, onFile }: { pending: boolean; onText: (text: string) => void; onFile: (file: File) => void }) {
  return (
    <form method="post" className="space-y-4" onSubmit={(e) => { e.preventDefault(); onText(String(new FormData(e.currentTarget).get("text") ?? "")); }}>
      <Field label="Paste"><Textarea name="text" rows={10} placeholder={EXAMPLE} autoComplete="off" spellCheck={false} dir="ltr" className="num" /></Field>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <Field label="Or choose a file" hint="Excel, CSV, text or Word, up to 2 MB and 1,000 mailboxes">
          <Input type="file" accept={ACCEPT} disabled={pending} onChange={(e) => { const [file] = e.target.files ?? []; e.target.value = ""; if (file) onFile(file); }} />
        </Field>
        <Button type="submit" disabled={pending}><FileUp /> {pending ? "Reading…" : "Read it"}</Button>
      </div>
    </form>
  );
}

/** What each column is, when its name doesn't say it. */
export function Columns({ start, pending, onBack, onDone }: { start: Sheet; pending: boolean; onBack: () => void; onDone: (sheet: Sheet) => void }) {
  const [sheet, setSheet] = useState(start);
  const { rows, header, mapping } = sheet;
  const set = (at: number, column: Column | null) => setSheet({ ...sheet, mapping: mapping.map((c, i) => (i === at ? column : c === column ? null : c)) });
  return (
    <div className="space-y-4">
      <p>What is in each column? We need the email and the password.</p>
      <Table head={mapping.map((column, i) => (
        <Select key={i} aria-label={`Column ${i + 1}`} value={column ?? ""} onChange={(e) => set(i, (e.target.value || null) as Column | null)} className="min-w-36">
          <option value="">Not used</option>
          {COLUMNS.map((c) => <option key={c} value={c}>{COLUMN_LABELS[c]}</option>)}
        </Select>
      ))}>
        {rows.slice(0, 5).map((cells, r) => (
          <tr key={r} className={header && r === 0 ? "text-hint" : undefined}>{mapping.map((column, i) => <td key={i} className="max-w-64 truncate">{column === "password" && !(header && r === 0) ? "••••••••" : cells[i]}</td>)}</tr>
        ))}
      </Table>
      <label className="flex w-fit items-center gap-2"><input type="checkbox" checked={header} onChange={(e) => setSheet({ ...sheet, header: e.target.checked })} /> The first row has the names of the columns</label>
      <div className="flex flex-wrap gap-2">
        <Button disabled={pending || !isMapped(mapping)} onClick={() => onDone(sheet)}>{pending ? "Reading…" : "Continue"}</Button>
        <Button variant="ghost" onClick={onBack}>Start again</Button>
      </div>
    </div>
  );
}

const targetValue = (t: Target | null) => (!t ? "" : "siteId" in t ? t.siteId : `+${t.create}`);
const readTarget = (value: string): Target | null => (!value ? null : value.startsWith("+") ? { create: value.slice(1) } : { siteId: value });
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** Ten tests a minute for each person, so a new one is possible every six seconds. */
const PER_MINUTE = 10;

export function Review({ start, plan, companies, onBusy, onBack, onDone }: { start: Row[]; plan: Plan; companies: Record<string, string>; onBusy: (busy: boolean) => void; onBack: () => void; onDone: (result: Imported, skipped: number) => void }) {
  const [rows, setRows] = useState(start);
  const [error, setError] = useState<string | null>(null);
  const [test, setTest] = useState<{ done: number; of: number; waiting: boolean } | null>(null);
  const [saving, save] = useTransition();
  const stopped = useRef(false);
  // Closing the dialog ends the tests too.
  useEffect(() => { stopped.current = false; return () => { stopped.current = true; }; }, []);

  const companyOf = (r: Row) => (r.target && "siteId" in r.target ? companies[r.target.siteId] : "") || "";
  const change = useMemo(() => (key: number, next: Partial<Row>) => setRows((all) => all.map((r) => {
    if (r.key !== key) return r;
    // What was tested is not what it is now.
    const same = Object.keys(next).every((k) => k === "on" || k === "target");
    return { ...r, ...next, ...(!same && { login: undefined, proof: undefined }) };
  })), []);
  const many = (which: (r: Row) => boolean, next: (r: Row) => Partial<Row>) => setRows((all) => all.map((r) => (which(r) ? { ...r, ...next(r) } : r)));

  // Repeated addresses are few, so only those rows look at the others.
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.address, (counts.get(r.address) ?? 0) + 1);
  const twins = (r: Row) => (counts.get(r.address)! > 1 ? rows : []);
  const going = rows.filter((r) => isGoing(r, plan, twins(r)));
  const homeless = [...new Set(rows.filter((r) => rowState(r, plan, twins(r)) === "site").map((r) => domainOf(r.address)))];
  const waitingForSite = rows.filter((r) => r.on && rowState(r, plan, twins(r)) === "site").length;
  const wrong = rows.filter((r) => rowProblem(r, twins(r))).length;
  const failures = rows.filter((r) => r.on && failed(r)).length;
  const testing = test !== null;

  const runTests = async () => {
    const list = going.filter((r) => !r.login);
    stopped.current = false;
    setError(null);
    let done = 0;
    for (const r of list) {
      for (;;) {
        if (stopped.current) break;
        setTest({ done, of: list.length, waiting: false });
        const answer = await testImportAction(settings(r, plan, companyOf(r)).box).catch(() => ({ error: "The connection was lost. Try again." }) as Awaited<ReturnType<typeof testImportAction>>);
        if (stopped.current) break;
        if (answer.wait) {
          setTest({ done, of: list.length, waiting: true });
          await sleep(5_000);
          continue;
        }
        if (answer.login) setRows((all) => all.map((x) => (x.key === r.key ? { ...x, login: answer.login, proof: answer.proof } : x)));
        else {
          setError(`${r.address}: ${answer.error}`);
          if (!answer.error?.startsWith("There is nothing")) stopped.current = true;
        }
        break;
      }
      if (stopped.current) break;
      done++;
    }
    setTest(null);
  };
  const submit = () => save(async () => {
    setError(null);
    onBusy(true);
    const { done, error: why } = await bulkImportAction(going.map((r) => {
      const saved = plan.existing[r.address];
      return { target: saved ? { siteId: saved.siteId } : r.target!, update: !!saved, box: settings(r, plan, companyOf(r)).box, proof: r.proof };
    })).catch(() => ({ done: undefined, error: "The connection was lost. Look at the mailboxes before you try again: some may be saved." }));
    onBusy(false);
    // The rows go away with this step, and the passwords with them.
    if (done) onDone(done, rows.length - going.length);
    else setError(why ?? "Something went wrong. Try again.");
  });

  const sites = <>{plan.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</>;
  return (
    <div className="space-y-4">
      {homeless.map((d) => {
        const { create } = plan.domains[d] ?? { create: null };
        const mine = rows.filter((r) => domainOf(r.address) === d && rowState(r, plan, twins(r)) === "site");
        const forAll = (next: Partial<Row>) => many((r) => mine.some((m) => m.key === r.key), () => next);
        return mine.some((r) => r.on) && (
          <div key={d} className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-warn-border bg-warn-bg px-3 py-2">
            <p className="text-warn-text">No site for <span className="type-label">{d}</span> · <Numbers>{plural(mine.length, "mailbox")}</Numbers></p>
            <div className="flex flex-wrap gap-2">
              {create && plan.canCreate && <Button variant="secondary" disabled={testing || saving} onClick={() => forAll({ target: { create }, on: true })}><CirclePlus /> Create site {create}</Button>}
              <Select aria-label={`Site for ${d}`} value="" disabled={testing || saving} onChange={(e) => forAll({ target: readTarget(e.target.value) })} className="w-44"><option value="">Choose a site…</option>{sites}</Select>
              <Button variant="ghost" disabled={testing || saving} onClick={() => forAll({ on: false })}>Skip</Button>
            </div>
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" disabled={testing || saving} onClick={() => many((r) => !rowProblem(r, twins(r)) && !plan.existing[r.address], () => ({ on: true }))}>Select all</Button>
        <Button variant="secondary" disabled={testing || saving} onClick={() => many(() => true, () => ({ on: false }))}>Select none</Button>
        {failures > 0 && <Button variant="secondary" disabled={testing || saving} onClick={() => many(failed, () => ({ on: false }))}>Skip <span className="num">{failures}</span> failed</Button>}
        <Select aria-label="Site for the selected ones" value="" disabled={testing || saving} onChange={(e) => { const target = readTarget(e.target.value); many((r) => r.on && !plan.existing[r.address], () => ({ target })); }} className="w-56"><option value="">Site for the selected…</option>{sites}</Select>
        <span className="ms-auto flex items-center gap-2">
          {test && <span role="status" className="type-hint text-muted"><Numbers>{`Tested ${test.done} of ${test.of}${test.waiting ? `, waiting: ${PER_MINUTE} a minute is the most` : ""}${test.of - test.done > PER_MINUTE ? ` · about ${Math.ceil((test.of - test.done) / PER_MINUTE)} min left` : ""}`}</Numbers></span>}
          {testing ? <Button variant="secondary" onClick={() => { stopped.current = true; }}>Stop</Button> : <Button variant="secondary" disabled={saving || !going.some((r) => !r.login)} onClick={() => void runTests()}><PlugZap /> Test logins</Button>}
        </span>
      </div>
      <Table head={[<span key="on" className="sr-only">Import</span>, "Address", "Password", "Incoming", "Outgoing", "Site", "Status"]}>
        {rows.map((r) => <Line key={r.key} row={r} plan={plan} company={companyOf(r)} problem={rowProblem(r, twins(r))} locked={testing || saving} change={change} />)}
      </Table>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={saving || testing || !going.length} onClick={submit}>{saving ? "Importing…" : `Import ${plural(going.length, "mailbox")}`}</Button>
        <Button variant="ghost" disabled={saving || testing} onClick={onBack}>Start again</Button>
        <p className="type-hint text-muted"><Numbers>{[waitingForSite && `${waitingForSite} without a site stay out`, wrong && `${wrong} can't be imported`, failures && `${failures} failed the test and can still be imported`].filter(Boolean).join(" · ")}</Numbers></p>
      </div>
    </div>
  );
}

/** "mail.example.com:993", where the port never breaks in two. Without a domain there is nothing to guess from. */
const Server = ({ host, port, guessed }: { host?: string; port: unknown; guessed: boolean }) =>
  !host || host.endsWith(".") ? "–" : <>{host}<wbr /><span className="whitespace-nowrap">:{String(port)}</span>{guessed && <Badge tone="warn" className="mt-1 flex w-fit">guessed</Badge>}</>;

const Line = memo(function Line({ row: r, plan, company, problem, locked, change }: { row: Row; plan: Plan; company: string; problem: string | null; locked: boolean; change: (key: number, next: Partial<Row>) => void }) {
  const [shown, setShown] = useState(false);
  const [edit, setEdit] = useState(false);
  const saved = plan.existing[r.address];
  const { box, guessed } = settings(r, plan, company);
  const create = plan.canCreate ? plan.domains[domainOf(r.address)]?.create : null;
  const own = plan.domains[domainOf(r.address)]?.siteId;
  const other = !saved && own && r.target && "siteId" in r.target && r.target.siteId !== own ? plan.sites.find((s) => s.id === own)?.name : null;
  const field = (label: string, key: "address" | "username" | "incomingHost" | "outgoingHost" | "password") => (
    <Field label={label}><Input value={r[key]} disabled={locked} autoComplete="off" spellCheck={false} type={key === "password" && !shown ? "password" : "text"} onChange={(e) => change(r.key, { [key]: key === "address" || key.endsWith("Host") ? e.target.value.trim().toLowerCase() : e.target.value })} /></Field>
  );
  return (
    <>
      <tr className={r.on ? undefined : "text-muted"}>
        <td><input type="checkbox" aria-label={`Import ${r.address}`} checked={r.on && !problem} disabled={locked || !!problem} onChange={(e) => change(r.key, { on: e.target.checked })} /></td>
        <td className="min-w-48"><span className="type-label wrap-anywhere">{r.address}</span>{r.username.toLowerCase() !== r.address && <span className="type-hint block wrap-anywhere text-muted">{r.username}</span>}</td>
        <td className="min-w-32">{r.password ? <span className="flex items-center gap-1"><code dir="ltr" className="num wrap-anywhere">{shown ? r.password : "••••••••"}</code><Button variant="ghost" size="icon" className="size-7" aria-label={`Show the password of ${r.address}`} aria-pressed={shown} onClick={() => setShown(!shown)}>{shown ? <EyeOff /> : <Eye />}</Button></span> : "–"}</td>
        <td className="min-w-40 wrap-anywhere"><Server host={box.incomingHost} port={box.incomingPort} guessed={guessed.incoming} /></td>
        <td className="min-w-40 wrap-anywhere"><Server host={box.outgoingHost} port={box.outgoingPort} guessed={guessed.outgoing} /></td>
        <td className="min-w-44">
          {saved ? (plan.sites.find((s) => s.id === saved.siteId)?.name ?? "Another site") : (
            <Select aria-label={`Site of ${r.address}`} value={targetValue(r.target)} disabled={locked} onChange={(e) => change(r.key, { target: readTarget(e.target.value) })}>
              <option value="">No site</option>
              {create && !own && <option value={`+${create}`}>Create {create}</option>}
              {plan.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          )}
          {other && <p className="type-hint mt-1 text-warn-text">The address belongs to {other}</p>}
        </td>
        <td className="min-w-48">
          <div className="flex items-start justify-between gap-2">
            <div className="space-y-1">
              {problem ? <Badge tone="bad" icon={CircleX}>{problem}</Badge>
                : saved ? <><Badge tone="warn" icon={Copy}>Already exists</Badge><Select aria-label={`What to do with ${r.address}`} value={r.on ? "update" : "skip"} disabled={locked} onChange={(e) => change(r.key, { on: e.target.value === "update" })}><option value="skip">Skip</option><option value="update">Update password</option></Select></>
                : !r.on ? <Badge tone="off" icon={CircleDashed}>Skipped</Badge>
                : r.target ? <Badge tone="ok" icon={CirclePlus}>New</Badge> : <Badge tone="warn" icon={CircleAlert}>No site</Badge>}
              {r.login && <p className={`type-hint flex items-start gap-1 ${loginWorks(r.login) ? "text-ok-text" : "text-bad-text"}`}>{loginWorks(r.login) ? <CircleCheck size={14} aria-hidden className="mt-0.5 shrink-0" /> : <CircleX size={14} aria-hidden className="mt-0.5 shrink-0" />}<span>{loginText(r.login)}</span></p>}
            </div>
            <Button variant="ghost" size="icon" className="size-7" aria-label={`Edit ${r.address}`} aria-expanded={edit} onClick={() => setEdit(!edit)}><Pencil /></Button>
          </div>
        </td>
      </tr>
      {edit && <tr><td /><td colSpan={6}><div className="grid gap-3 sm:grid-cols-3">{field("Address", "address")}{field("Password", "password")}{!saved && <>{field("Username", "username")}{field("Incoming server", "incomingHost")}{field("Outgoing server", "outgoingHost")}</>}</div></td></tr>}
    </>
  );
});

export function Done({ result: { sites, created, updated, notSaved }, skipped, onClose }: { result: Imported; skipped: number; onClose: () => void }) {
  return (
    <div className="space-y-4">
      <Notice tone={notSaved ? "warn" : "ok"} title={notSaved ? "Some were not saved" : "Imported"}>
        <Numbers>{`${created} created, ${updated} updated, ${skipped} skipped${notSaved ? `, ${notSaved} not saved` : ""}.`}</Numbers>
      </Notice>
      <ul className="space-y-2">
        {sites.map((s, i) => (
          <li key={i} className="wrap-anywhere">
            {s.id ? <Link href={`/sites/${s.id}/accounts`} onClick={onClose} className={textLink}>{s.name}</Link> : <span className="type-label">{s.name}</span>}
            {s.isNew && <Badge className="ms-2">New site, getting its data</Badge>}
            <span className="text-muted"> · {s.error ? <span className="text-bad-text">Nothing saved. {s.error}</span> : <Numbers>{[s.created && `${s.created} created`, s.updated && `${s.updated} updated`].filter(Boolean).join(", ")}</Numbers>}</span>
          </li>
        ))}
      </ul>
      <Button onClick={onClose}>Close</Button>
    </div>
  );
}
