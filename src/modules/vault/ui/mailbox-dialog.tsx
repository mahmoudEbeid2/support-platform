"use client";

import { ClipboardPaste, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { mailHosts } from "@/core/providers/mail-hosts";
import { Dialog } from "@/ui/dialog";
import { ActionForm, useAction } from "@/ui/form";
import { Button, Field, Input, Notice, Select, Textarea } from "@/ui/kit";
import { PasswordField } from "@/ui/password-field";
import { toast } from "@/ui/toast";
import { importMailboxesAction, saveMailboxAction } from "../actions";
import { INCOMING_TYPES, SECURITIES, SECURITY_LABELS, type IncomingType, type Security } from "../constants";
import type { MailboxView } from "../mailboxes";
import { readMailboxes, type PastedMailbox } from "../paste";
import { SecretInputs } from "./secret-inputs";

export interface MailSite {
  id: string;
  /** Registrable domain: addresses normally end with it. */
  domain: string;
  /** Who runs its email, as far as we know. */
  provider: string;
}

/** On the site's own domain, or under it. */
const isOwn = (address: string, domain: string) => {
  const at = address.trim().toLowerCase().split("@")[1];
  return !at || at === domain || at.endsWith(`.${domain}`);
};
const Foreign = ({ address, domain }: { address: string; domain: string }) => (isOwn(address, domain) ? null : <Notice tone="warn">This address is not on {domain}. You can save it anyway.</Notice>);

const PORTS: Record<IncomingType, Record<Security, number>> = { imap: { ssl: 993, starttls: 143, none: 143 }, pop3: { ssl: 995, starttls: 110, none: 110 } };
const OUT_PORTS: Record<Security, number> = { ssl: 465, starttls: 587, none: 25 };

export function MailboxDialog({ trigger, site, box, problem }: { trigger: ReactNode; site: MailSite; box?: MailboxView; problem: string | null }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen} trigger={trigger} title={box ? "Edit mailbox" : "Add mailbox"} description={box ? undefined : "An email address of this site only."} className="max-w-xl">
      {problem ? <Notice tone="warn" title="The vault isn't set up">{problem}</Notice> : <Form site={site} box={box} onDone={(message) => { setOpen(false); toast.success(message); }} />}
    </Dialog>
  );
}

function Form({ site, box, onDone }: { site: MailSite; box?: MailboxView; onDone: (message: string) => void }) {
  const [address, setAddress] = useState(box?.address ?? "");
  const start = box ?? { ...mailHosts(site.provider, site.domain), incomingType: "imap" as const };
  const [incoming, setIncoming] = useState<{ type: IncomingType; security: Security; port: number | string }>({ type: start.incomingType, security: start.incomingSecurity, port: start.incomingPort });
  const [outgoing, setOutgoing] = useState<{ security: Security; port: number | string }>({ security: start.outgoingSecurity, port: start.outgoingPort });
  const securities = SECURITIES.map((s) => <option key={s} value={s}>{SECURITY_LABELS[s]}</option>);
  return (
    <ActionForm action={saveMailboxAction.bind(null, site.id, box?.id ?? null)} submit={box ? "Save" : "Add mailbox"} onDone={onDone}>
      <Field label="Address"><Input name="address" type="email" required value={address} onChange={(e) => setAddress(e.target.value)} maxLength={320} autoComplete="off" placeholder={`info@${site.domain}`} /></Field>
      <Foreign address={address} domain={site.domain} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Username"><Input name="username" defaultValue={box?.username} maxLength={320} autoComplete="off" placeholder={address || "The address"} /></Field>
        <Field label="Company"><Input name="provider" defaultValue={box?.provider ?? site.provider} maxLength={120} autoComplete="off" /></Field>
        <Field label="Webmail" className="sm:col-span-2"><Input name="webmailUrl" type="url" defaultValue={start.webmailUrl ?? ""} placeholder="https://" maxLength={2000} autoComplete="off" /></Field>
      </div>
      <SecretInputs password={box?.hasPassword} notes={box?.hasNotes} />
      <fieldset className="grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
        <legend className="sr-only">Server settings</legend>
        <Field label="Incoming server" className="sm:col-span-2"><Input name="incomingHost" defaultValue={start.incomingHost} maxLength={253} autoComplete="off" /></Field>
        <div className="grid grid-cols-3 gap-2 sm:col-span-2">
          <Field label="Type"><Select name="incomingType" value={incoming.type} onChange={(e) => { const type = e.target.value as IncomingType; setIncoming({ ...incoming, type, port: PORTS[type][incoming.security] }); }}>{INCOMING_TYPES.map((t) => <option key={t} value={t}>{t.toUpperCase()}</option>)}</Select></Field>
          <Field label="Security"><Select name="incomingSecurity" value={incoming.security} onChange={(e) => { const security = e.target.value as Security; setIncoming({ ...incoming, security, port: PORTS[incoming.type][security] }); }}>{securities}</Select></Field>
          <Field label="Port"><Input name="incomingPort" type="number" min={1} max={65535} value={incoming.port} onChange={(e) => setIncoming({ ...incoming, port: e.target.value })} /></Field>
        </div>
        <Field label="Outgoing server (SMTP)" className="sm:col-span-2"><Input name="outgoingHost" defaultValue={start.outgoingHost} maxLength={253} autoComplete="off" /></Field>
        <div className="grid grid-cols-2 gap-2 sm:col-span-2">
          <Field label="Security"><Select name="outgoingSecurity" value={outgoing.security} onChange={(e) => { const security = e.target.value as Security; setOutgoing({ security, port: OUT_PORTS[security] }); }}>{securities}</Select></Field>
          <Field label="Port"><Input name="outgoingPort" type="number" min={1} max={65535} value={outgoing.port} onChange={(e) => setOutgoing({ ...outgoing, port: e.target.value })} /></Field>
        </div>
      </fieldset>
      {box?.quotaSource !== "cpanel" && (
        <div className="grid grid-cols-2 gap-2 border-t border-line pt-4">
          <Field label="Space used (MB)" hint="By hand, until cPanel tells us."><Input name="quotaUsedMb" type="number" min={0} step="any" defaultValue={box?.quotaUsedMb ?? ""} /></Field>
          <Field label="Limit (MB)"><Input name="quotaLimitMb" type="number" min={0} step="any" defaultValue={box?.quotaLimitMb ?? ""} /></Field>
        </div>
      )}
    </ActionForm>
  );
}

const EXAMPLE = "Username: info@example.com\nPassword: …\nIncoming Server: mail.example.com\nOutgoing Server: mail.example.com";

/** Reads what someone pasted, here in the browser. Only the fields are sent, and only when they press Add. `text`: it is open, with this text read already. */
export function ImportMailboxes({ site, problem, text, onClose, onSaved }: { site: MailSite; problem: string | null; text?: string; onClose?: () => void; onSaved?: () => void }) {
  const [open, setOpen] = useState(text !== undefined);
  const [list, setList] = useState<(PastedMailbox & { key: number })[] | null>(() => (text === undefined ? null : readMailboxes(text).map((b, key) => ({ ...b, key }))));
  const [nothing, setNothing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useAction();
  const reset = (next: boolean) => {
    setOpen(next);
    if (!next) onClose?.();
    setList(null);
    setNothing(false);
    setError(null);
  };
  const set = (key: number, change: Partial<PastedMailbox>) => setList((l) => l!.map((b) => (b.key === key ? { ...b, ...change } : b)));
  const save = () => run(async () => {
    const start = mailHosts(site.provider, site.domain);
    const result = await importMailboxesAction(site.id, list!.map(({ address, username, password, incomingType, ...b }) => {
      const outgoingPort = b.outgoingPort ?? (b.outgoingHost ? 465 : start.outgoingPort);
      // Other servers than those of the site's email company: we don't know who it is.
      const same = !b.incomingHost || b.incomingHost === start.incomingHost;
      return {
        address, username, password: password || undefined, provider: same ? site.provider : "", webmailUrl: (same && start.webmailUrl) || null, incomingType,
        incomingHost: b.incomingHost || start.incomingHost, incomingPort: b.incomingPort ?? PORTS[incomingType].ssl, incomingSecurity: [143, 110].includes(b.incomingPort ?? 0) ? "starttls" as const : "ssl" as const,
        outgoingHost: b.outgoingHost || start.outgoingHost, outgoingPort, outgoingSecurity: [587, 25].includes(outgoingPort) ? "starttls" as const : "ssl" as const,
      };
    }));
    setError(result?.error ?? null);
    if (result?.ok) {
      onSaved?.();
      reset(false);
    }
    // The error stays in the dialog, next to what has to change.
    return result?.error ? null : result;
  });
  return (
    <Dialog open={open} onOpenChange={reset} trigger={text === undefined && <Button variant="secondary"><ClipboardPaste /> Paste details</Button>} title="Paste mailbox details" description="One or several at once, the way the hosting company sends them. The text stays in your browser." className="max-w-xl">
      {problem ? <Notice tone="warn" title="The vault isn't set up">{problem}</Notice> : !list ? (
        <form
          method="post" className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const found = readMailboxes(String(new FormData(e.currentTarget).get("text")));
            setNothing(!found.length);
            if (found.length) setList(found.map((b, key) => ({ ...b, key })));
          }}
        >
          <Field label="Details"><Textarea name="text" rows={8} required placeholder={EXAMPLE} autoComplete="off" spellCheck={false} dir="ltr" className="num" /></Field>
          {nothing && <Notice tone="error">We found no email address after “Username:” or “Email:”.</Notice>}
          <Button type="submit">Read it</Button>
        </form>
      ) : (
        <div className="space-y-4">
          <ul className="space-y-4">
            {list.map((b) => (
              <li key={b.key} className="space-y-3 rounded-card border border-line p-3">
                <div className="flex items-end gap-2">
                  <Field label="Address" className="flex-1"><Input type="email" value={b.address} onChange={(e) => set(b.key, { address: e.target.value })} autoComplete="off" /></Field>
                  {list.length > 1 && <Button variant="ghost" size="icon" aria-label={`Leave out ${b.address}`} onClick={() => setList(list.filter((x) => x.key !== b.key))}><X /></Button>}
                </div>
                <Foreign address={b.address} domain={site.domain} />
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Username"><Input value={b.username} onChange={(e) => set(b.key, { username: e.target.value })} autoComplete="off" /></Field>
                  <PasswordField label="Password" value={b.password} onChange={(e) => set(b.key, { password: e.target.value })} autoComplete="new-password" />
                  <Field label="Incoming server"><Input value={b.incomingHost} onChange={(e) => set(b.key, { incomingHost: e.target.value })} placeholder={mailHosts(site.provider, site.domain).incomingHost} autoComplete="off" /></Field>
                  <Field label="Outgoing server"><Input value={b.outgoingHost} onChange={(e) => set(b.key, { outgoingHost: e.target.value })} placeholder={mailHosts(site.provider, site.domain).outgoingHost} autoComplete="off" /></Field>
                </div>
              </li>
            ))}
          </ul>
          {error && <Notice tone="error">{error}</Notice>}
          <div className="flex flex-wrap gap-2">
            <Button disabled={pending} onClick={save}>{pending ? "Saving…" : list.length === 1 ? "Add mailbox" : `Add ${list.length} mailboxes`}</Button>
            <Button variant="ghost" onClick={() => setList(null)}>Start again</Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
