"use client";

import { Pencil, ShieldCheck, Smartphone } from "lucide-react";
import { useState, type ReactNode } from "react";
import { sameName } from "@/core/providers/same";
import { Dialog } from "@/ui/dialog";
import { FormDialog, useAction } from "@/ui/form";
import { Button, Field, Input, Notice, Select, Textarea } from "@/ui/kit";
import { importTotpAction, saveTotpAction, saveTotpSettingsAction } from "../actions";
import { matchEntry, type TotpEntry, type TotpRead } from "../otpauth";
import { ReadTotp } from "./read-totp";
import { Saved } from "./secret-inputs";

const KeepPhone = () => <Notice tone="warn">Keep it on a phone too. If this system is down, the phone is how you get in.</Notice>;
const nameOf = (e: TotpEntry) => [e.issuer, e.label].filter(Boolean).join(" · ") || "Without a name";
const Skipped = ({ names }: { names: string[] }) => names.length > 0 && <Notice tone="warn">Left out, because this kind of code isn&apos;t supported: {names.join(", ")}.</Notice>;

/** 2FA for one account. `replace`: it has one already. */
export function AddTotp({ account, replace, trigger }: { account: { id: string; name: string; username: string }; replace?: boolean; trigger?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<TotpRead | null>(null);
  const [at, setAt] = useState(0);
  const [pending, run] = useAction();
  const e = read?.entries[at];
  const got = (r: TotpRead) => {
    if (!r.entries.length) throw new Error("This kind of code isn't supported: it counts instead of following the clock.");
    setRead(r);
    setAt(Math.max(0, r.entries.findIndex((x) => x.label && x.label.toLowerCase() === account.username.toLowerCase())));
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setRead(null);
      }}
      trigger={trigger ?? <Button variant="secondary"><ShieldCheck /> Add 2FA</Button>}
      title={replace ? "Replace 2FA" : "Add 2FA"}
      description={`The codes of ${account.name}, next to its password. On its website, turn on 2FA with an authenticator app to get the QR code.`}
    >
      {e ? (
        <form method="post" className="space-y-4" onSubmit={(ev) => {
          ev.preventDefault();
          const fd = new FormData(ev.currentTarget);
          run(async () => {
            const result = await saveTotpAction(account.id, { ...e, issuer: String(fd.get("issuer")), label: String(fd.get("label")) }, !!replace);
            if (!result?.error) setOpen(false);
            return result;
          });
        }}>
          {read.entries.length > 1 && <Field label="Which one is it?"><Select value={at} onChange={(ev) => setAt(Number(ev.target.value))}>{read.entries.map((x, i) => <option key={i} value={i}>{nameOf(x)}</option>)}</Select></Field>}
          <div key={at} className="grid gap-4 sm:grid-cols-2">
            <Field label="Company"><Input name="issuer" defaultValue={e.issuer || account.name} maxLength={120} /></Field>
            <Field label="Username"><Input name="label" defaultValue={e.label || account.username} maxLength={320} /></Field>
          </div>
          <p className="type-hint text-hint">The key was read. <span className="num">{e.digits}</span> digits, a new code every <span className="num">{e.period}</span> seconds.</p>
          {replace && <Notice tone="warn">The codes that are here now stop. Only do this after you made new ones on their website.</Notice>}
          <KeepPhone />
          <div className="flex flex-wrap gap-2"><Button type="submit" disabled={pending}>{pending ? "Saving…" : replace ? "Replace" : "Save 2FA"}</Button><Button variant="ghost" onClick={() => setRead(null)}>Start again</Button></div>
        </form>
      ) : <ReadTotp onRead={got} />}
    </Dialog>
  );
}

const Codes = ({ keep }: { keep?: ReactNode }) => (
  <div className="space-y-1">
    <Field label="Backup codes" hint="The ones their website gave for when the phone is lost. Encrypted."><Textarea name="backupCodes" rows={4} maxLength={5000} autoComplete="off" className="num" /></Field>
    {keep}
  </div>
);
export const TotpSettings = ({ accountId, totp }: { accountId: string; totp: { hasBackupCodes: boolean; notifyOwnerOnView: boolean } }) => (
  <FormDialog label="2FA settings" icon={<Pencil />} compact title="2FA settings" action={saveTotpSettingsAction.bind(null, accountId)} submit="Save" done="Saved.">
    {totp.hasBackupCodes ? <Saved label="Backup codes" name="backupCodes">{(keep) => <Codes keep={keep} />}</Saved> : <Codes />}
    <label className="flex items-start gap-2 text-fg-2"><input type="checkbox" name="notifyOwnerOnView" defaultChecked={totp.notifyOwnerOnView} className="mt-1" /><span>Tell the Owners when someone looks at a code <span className="type-hint block text-hint">For accounts where every look matters.</span></span></label>
  </FormDialog>
);

export interface ImportTarget { id: string; name: string; provider: string; username: string; hasTotp: boolean }
interface Row { entry: TotpEntry; on: boolean; accountId: string }

/** The export of Google Authenticator: many accounts in one or several QR codes. */
export function ImportTotp({ accounts }: { accounts: ImportTarget[] }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [parts, setParts] = useState<{ batch: number; of: number; got: number[] } | null>(null);
  const [pending, run] = useAction();
  const free = accounts.filter((a) => !a.hasTotp);
  const add = (r: TotpRead) => {
    setRows((old) => {
      const out = [...old];
      for (const entry of r.entries) {
        if (out.some((o) => o.entry.secret === entry.secret)) continue;
        const match = matchEntry(entry, accounts, sameName);
        const taken = !!match && (match.hasTotp || out.some((o) => o.accountId === match.id));
        // One that is here already is probably the same code.
        out.push({ entry, on: !match?.hasTotp, accountId: match && !taken ? match.id : "" });
      }
      return out;
    });
    setSkipped((old) => [...new Set([...old, ...r.skipped])]);
    if (r.part) setParts((old) => ({ batch: r.part!.batch, of: r.part!.of, got: [...new Set([...(old?.batch === r.part!.batch ? old.got : []), r.part!.index])] }));
  };
  const change = (i: number, c: Partial<Row>) => setRows((old) => old.map((r, n) => (n === i ? { ...r, ...c } : r)));
  const reset = () => {
    setRows([]);
    setSkipped([]);
    setParts(null);
  };
  const chosen = rows.filter((r) => r.on);
  const missing = parts ? parts.of - parts.got.length : 0;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        reset();
      }}
      trigger={<Button variant="secondary"><Smartphone /> Import 2FA</Button>}
      title="Import 2FA from a phone"
      description="In Google Authenticator: menu › Transfer accounts › Export accounts. Take a picture of every QR code with another phone, screenshots are blocked."
    >
      <div className="space-y-4">
        {rows.length > 0 && (
          <>
            {missing > 0 && <Notice tone="warn">This export has <span className="num">{parts!.of}</span> QR codes and <span className="num">{missing}</span> {missing === 1 ? "is" : "are"} missing. Add {missing === 1 ? "it" : "them"} below.</Notice>}
            <ul className="space-y-3">
              {rows.map((r, i) => (
                <li key={r.entry.secret} className="space-y-2 rounded-control border border-line p-3">
                  <label className="flex items-start gap-2"><input type="checkbox" checked={r.on} onChange={(e) => change(i, { on: e.target.checked })} className="mt-1" /><span className="min-w-0 wrap-anywhere"><span className="type-label">{r.entry.issuer || r.entry.label || "Without a name"}</span>{r.entry.issuer && r.entry.label && <span className="type-hint block text-muted">{r.entry.label}</span>}</span></label>
                  {r.on ? (
                    <Select aria-label={`Account for ${nameOf(r.entry)}`} value={r.accountId} onChange={(e) => change(i, { accountId: e.target.value })}>
                      <option value="">New account</option>
                      {free.map((a) => <option key={a.id} value={a.id} disabled={rows.some((o, n) => n !== i && o.on && o.accountId === a.id)}>{a.name}{a.username && ` (${a.username})`}</option>)}
                    </Select>
                  ) : matchEntry(r.entry, accounts, sameName)?.hasTotp && <p className="type-hint text-hint">This account has 2FA here already.</p>}
                </li>
              ))}
            </ul>
          </>
        )}
        <Skipped names={skipped} />
        {(!rows.length || missing > 0) && <ReadTotp many onRead={add} />}
        {rows.length > 0 && (
          <>
            <KeepPhone />
            <div className="flex flex-wrap gap-2">
              <Button disabled={pending || !chosen.length} onClick={() => run(async () => {
                const result = await importTotpAction(chosen.map(({ entry, accountId }) => ({ entry, accountId: accountId || null })));
                if (!result?.error) setOpen(false);
                return result;
              })}>{pending ? "Saving…" : `Import ${chosen.length}`}</Button>
              <Button variant="ghost" onClick={reset}>Start again</Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
