"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { sameName } from "@/core/providers/same";
import { Dialog } from "@/ui/dialog";
import { ActionForm } from "@/ui/form";
import { Field, Input, Notice, Select } from "@/ui/kit";
import { PasswordField } from "@/ui/password-field";
import { toast } from "@/ui/toast";
import { saveAccountAction } from "../actions";
import { ACCESS_LABELS, ACCESS_STATUSES, ACCOUNT_KINDS, KIND_LABELS, type AccountKind } from "../constants";
import { suggest, type Candidate, type FoundSite } from "../match";
import type { AccountView } from "../service";
import { Saved, SecretInputs } from "./secret-inputs";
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

export interface AccountStart { kind?: AccountKind; provider?: string; username?: string; password?: string; loginUrl?: string }

/** Adds an account, or changes one. `start` fills the form in for a new one. */
export function AccountDialog({ trigger, account, start, context, stay, open: startOpen = false, onClose, onSaved }: {
  /** Without it, it is open from the start. */
  trigger?: ReactNode;
  account?: AccountView;
  start?: AccountStart;
  context: FormContext;
  /** Doesn't go to the page of the new account. */
  stay?: boolean;
  open?: boolean;
  onClose?: () => void;
  onSaved?: () => void;
}) {
  const [open, setShown] = useState(startOpen || !trigger);
  const setOpen = (on: boolean) => {
    setShown(on);
    if (!on) onClose?.();
  };
  const router = useRouter();
  return (
    <Dialog open={open} onOpenChange={setOpen} trigger={trigger} title={account ? "Edit account" : "Add account"} description={account ? undefined : "A login somewhere, such as the hosting company. One account can belong to many sites."} className="max-w-xl">
      <Form
        {...{ account, start, context }}
        onDone={(id) => {
          onSaved?.();
          setOpen(false);
          toast.success(account ? "Account saved." : "Account added.");
          if (!account && !stay) router.push(`/accounts/${id}`);
        }}
      />
    </Dialog>
  );
}

function Form({ account, start, context, onDone }: { account?: AccountView; start?: AccountStart; context: FormContext; onDone: (id: string) => void }) {
  const [kind, setKind] = useState<AccountKind>(account?.kind ?? start?.kind ?? "hosting");
  const [provider, setProvider] = useState(account?.provider ?? start?.provider ?? "");
  const [url, setUrl] = useState<string | null>(account?.loginUrl ?? start?.loginUrl ?? null);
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
        <Field label="Username or email" className="sm:col-span-2"><Input name="username" defaultValue={account?.username ?? start?.username} maxLength={320} autoComplete="off" /></Field>
      </div>
      <datalist id="vault-providers">{context.providers.map((p) => <option key={p.name} value={p.name} />)}</datalist>
      <SecretInputs password={account?.hasPassword} notes={account?.hasNotes} start={start?.password} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Can we get in?">
          <Select name="accessStatus" defaultValue={account?.accessStatus ?? "have_access"}>{ACCESS_STATUSES.map((s) => <option key={s} value={s}>{ACCESS_LABELS[s]}</option>)}</Select>
        </Field>
        <Field label="Who has it"><Input name="accessNote" defaultValue={account?.accessNote} maxLength={300} autoComplete="off" placeholder="The client's old agency" /></Field>
        <Field label="Responsible" className="sm:col-span-2">
          <Select name="ownerId" defaultValue={account?.ownerId ?? ""}><option value="">Nobody</option>{context.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>
        </Field>
      </div>
      {(kind === "hosting" || kind === "email") && (
        <details open={account?.hasApiToken} className="rounded-control border border-line px-3 py-2">
          <summary className="type-label w-fit rounded-control text-fg-2">cPanel, to see how full the mailboxes are</summary>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Field label="cPanel address" hint="With another address, the token has to be typed again."><Input name="cpanelUrl" type="url" placeholder="https://server.example.com:2083" defaultValue={account?.cpanelUrl ?? ""} maxLength={2000} autoComplete="off" /></Field>
            <Field label="cPanel username"><Input name="cpanelUser" defaultValue={account?.cpanelUser ?? ""} maxLength={64} autoComplete="off" /></Field>
            <div className="sm:col-span-2">
              {account?.hasApiToken ? <Saved label="API token" name="apiToken">{(keep) => <TokenInput keep={keep} />}</Saved> : <TokenInput />}
            </div>
          </div>
        </details>
      )}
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

const TokenInput = ({ keep }: { keep?: ReactNode }) => <PasswordField label="API token" name="apiToken" autoComplete="new-password" maxLength={500} action={keep} hint="From cPanel › Security › Manage API Tokens. We only read the mailbox usage with it." />;
