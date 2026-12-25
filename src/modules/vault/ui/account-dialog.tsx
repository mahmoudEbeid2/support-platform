"use client";

import { WandSparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { sameName } from "@/core/providers/same";
import { Dialog } from "@/ui/dialog";
import { ActionForm } from "@/ui/form";
import { Badge, Button, Field, Input, Notice, Select, Textarea } from "@/ui/kit";
import { PasswordField } from "@/ui/password-field";
import { toast } from "@/ui/toast";
import { saveAccountAction } from "../actions";
import { ACCESS_LABELS, ACCESS_STATUSES, ACCOUNT_KINDS, KIND_LABELS, type AccountKind } from "../constants";
import { suggest, type Candidate, type FoundSite } from "../match";
import type { AccountView } from "../service";
import { pairsOf, sitesWaiting, SuggestionList } from "./suggested-sites";

/** What the form needs to know besides the account. */
export interface FormContext {
  providers: { name: string; url: string | null }[];
  people: { id: string; name: string }[];
  /** The other accounts, to know which one a site belongs to. */
  others: Candidate[];
  /** The sites without an account for something. */
  sites: FoundSite[];
  /** Why nothing can be saved. */
  problem: string | null;
}

const LETTERS = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789-_.!@#%+=";
const LENGTH = 20;
/** Without letters that look alike. */
function newPassword() {
  let out = "";
  // Above this, the first letters of the list would come more often.
  const limit = 256 - (256 % LETTERS.length);
  while (out.length < LENGTH) for (const b of crypto.getRandomValues(new Uint8Array(32))) if (b < limit && out.length < LENGTH) out += LETTERS[b % LETTERS.length];
  return out;
}

/** Something that is saved already: it can be replaced or removed, never seen here. */
function Saved({ label, name, children }: { label: string; name: string; children: (keep: ReactNode) => ReactNode }) {
  const [state, setState] = useState<"keep" | "replace" | "remove">("keep");
  const keep = <button type="button" className="type-hint rounded-control text-muted hover:text-fg" onClick={() => setState("keep")}>Keep the saved one</button>;
  if (state === "replace") return children(keep);
  return (
    <div className="space-y-1">
      <p className="type-label text-fg-2">{label}</p>
      <div className="flex min-h-9 flex-wrap items-center gap-2">
        {state === "keep" ? (
          <>
            <Badge tone="ok">Saved</Badge>
            <Button variant="secondary" onClick={() => setState("replace")}>Replace</Button>
            <Button variant="ghost" onClick={() => setState("remove")}>Remove</Button>
          </>
        ) : <><input type="hidden" name={`remove-${name}`} value="1" /><span className="text-warn-text">Removed when you save.</span> {keep}</>}
      </div>
    </div>
  );
}

function PasswordInput({ keep }: { keep?: ReactNode }) {
  const [value, setValue] = useState("");
  return (
    <PasswordField
      label="Password" name="password" autoComplete="new-password" maxLength={1000} value={value} onChange={(e) => setValue(e.target.value)}
      action={<span className="flex gap-3">{keep}<button type="button" className="type-hint inline-flex items-center gap-1 rounded-control text-brand hover:underline" onClick={() => setValue(newPassword())}><WandSparkles size={12} aria-hidden /> Generate</button></span>}
      hint="Encrypted before it is saved. Only people you give the account to can open it."
    />
  );
}

/** Adds an account, or changes one. `start` fills the form in for a new one. */
export function AccountDialog({ trigger, account, start, context, stay, open: startOpen = false }: {
  trigger: ReactNode;
  account?: AccountView;
  start?: { kind?: AccountKind; provider?: string };
  context: FormContext;
  /** Doesn't go to the page of the new account. */
  stay?: boolean;
  open?: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  const router = useRouter();
  return (
    <Dialog open={open} onOpenChange={setOpen} trigger={trigger} title={account ? "Edit account" : "Add account"} description={account ? undefined : "A login somewhere, such as the hosting company. One account can belong to many sites."} className="max-w-xl">
      <Form
        {...{ account, start, context }}
        onDone={(id) => {
          setOpen(false);
          toast.success(account ? "Account saved." : "Account added.");
          if (!account && !stay) router.push(`/accounts/${id}`);
        }}
      />
    </Dialog>
  );
}

function Form({ account, start, context, onDone }: { account?: AccountView; start?: { kind?: AccountKind; provider?: string }; context: FormContext; onDone: (id: string) => void }) {
  const [kind, setKind] = useState<AccountKind>(account?.kind ?? start?.kind ?? "hosting");
  const [provider, setProvider] = useState(account?.provider ?? start?.provider ?? "");
  const [url, setUrl] = useState<string | null>(account?.loginUrl ?? null);
  const [off, setOff] = useState(new Set<string>());
  const known = context.providers.find((p) => sameName(p.name, provider));
  const list = suggest({ id: account?.id ?? "", kind, provider }, context.others, context.sites);
  if (context.problem) return <Notice tone="warn" title="The vault isn't set up">{context.problem}</Notice>;
  return (
    <ActionForm action={saveAccountAction.bind(null, account?.id ?? null)} submit={account ? "Save" : "Add account"} onDone={onDone}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Company">
          <Input name="provider" value={provider} onChange={(e) => setProvider(e.target.value)} list="vault-providers" maxLength={120} autoComplete="off" placeholder="Natro, Hetzner, Figma…" />
        </Field>
        <Field label="Used for">
          <Select name="kind" value={kind} onChange={(e) => setKind(e.target.value as AccountKind)}>{ACCOUNT_KINDS.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}</Select>
        </Field>
        <Field label="Name" hint="What the team calls it." className="sm:col-span-2">
          <Input name="name" defaultValue={account?.name} required maxLength={120} autoComplete="off" placeholder={provider ? `${provider} – main account` : undefined} />
        </Field>
        <Field label="Login page" className="sm:col-span-2">
          <Input name="loginUrl" type="url" placeholder="https://" value={url ?? known?.url ?? ""} onChange={(e) => setUrl(e.target.value)} maxLength={2000} autoComplete="off" />
        </Field>
        <Field label="Username or email" className="sm:col-span-2"><Input name="username" defaultValue={account?.username} maxLength={320} autoComplete="off" /></Field>
      </div>
      <datalist id="vault-providers">{context.providers.map((p) => <option key={p.name} value={p.name} />)}</datalist>
      {account?.hasPassword ? <Saved label="Password" name="password">{(keep) => <PasswordInput keep={keep} />}</Saved> : <PasswordInput />}
      {account?.hasNotes
        ? <Saved label="Private notes" name="notes">{(keep) => <Notes keep={keep} />}</Saved>
        : <Notes />}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Can we get in?">
          <Select name="accessStatus" defaultValue={account?.accessStatus ?? "have_access"}>{ACCESS_STATUSES.map((s) => <option key={s} value={s}>{ACCESS_LABELS[s]}</option>)}</Select>
        </Field>
        <Field label="Who has it"><Input name="accessNote" defaultValue={account?.accessNote} maxLength={300} autoComplete="off" placeholder="The client's old agency" /></Field>
        <Field label="Responsible" className="sm:col-span-2">
          <Select name="ownerId" defaultValue={account?.ownerId ?? ""}><option value="">Nobody</option>{context.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
        </Field>
      </div>
      <label className="flex items-start gap-2 text-fg-2">
        <input type="checkbox" name="isCritical" defaultChecked={account?.isCritical} className="mt-1" />
        <span>Critical <span className="type-hint block text-hint">Losing it would stop our work, such as the main Google or Cloudflare account.</span></span>
      </label>
      {list.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="type-label mb-2 text-fg-2">{sitesWaiting(list, known?.name ?? provider.trim())}</legend>
          <SuggestionList list={list} off={off} onChange={setOff} />
          <p className="type-hint text-hint">The checked ones are linked when you save.</p>
        </fieldset>
      )}
      <input type="hidden" name="link" value={JSON.stringify(pairsOf(list.filter((s) => !off.has(s.site.id))))} />
      <input type="hidden" name="refuse" value={JSON.stringify(pairsOf(list.filter((s) => off.has(s.site.id))))} />
    </ActionForm>
  );
}

const Notes = ({ keep }: { keep?: ReactNode }) => (
  <div className="space-y-1">
    <Field label="Private notes" hint="Encrypted like the password: recovery answers, a PIN, who to call."><Textarea name="notes" rows={2} maxLength={10_000} autoComplete="off" /></Field>
    {keep}
  </div>
);
