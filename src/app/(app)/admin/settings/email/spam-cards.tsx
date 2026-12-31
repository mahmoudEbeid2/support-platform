"use client";

import { CircleCheck, CircleOff } from "lucide-react";
import { useState } from "react";
import type { spamSettings } from "@/core/settings/sending";
import { saveSeedInboxAction, saveSpamhausKeyAction } from "@/core/settings/sending-actions";
import { testSeedInboxAction } from "@/modules/vault/actions";
import { ActionButton, SettingsForm } from "@/ui/form";
import { Badge, Card, Field, Input } from "@/ui/kit";
import { SecretField } from "../sending-parts";

const isGoogle = (address: string) => /@(gmail|googlemail)\.com$/i.test(address.trim());

/** An inbox of our own to send tests to, and an account at Spamhaus. */
export function SpamCards({ settings: s }: { settings: Awaited<ReturnType<typeof spamSettings>> }) {
  const [v, setV] = useState({ address: s.seed.address, host: s.seed.host, port: String(s.seed.port), inbox: s.seed.inbox, spam: s.seed.spam });
  const input = (key: keyof typeof v) => ({ name: key, value: v[key], onChange: (e: { target: { value: string } }) => setV({ ...v, [key]: e.target.value }) });
  const typed = (address: string) => setV(isGoogle(address) && !v.host ? { ...v, address, host: "imap.gmail.com", port: "993", inbox: "INBOX", spam: "[Gmail]/Spam" } : { ...v, address });
  const locked = s.locked !== null;
  return (
    <>
      <Card
        title={<span className="flex flex-wrap items-center gap-2">Spam test inbox {s.ready ? <Badge tone="ok" icon={CircleCheck}>Saved</Badge> : <Badge tone="off" icon={CircleOff}>Not set up</Badge>}</span>}
        hint="An inbox of our own. “Send test” on a mailbox sends one email to it, looks if it landed in the inbox or in spam, and deletes it."
        actions={s.ready && <ActionButton action={testSeedInboxAction}>Test this inbox</ActionButton>}
      >
        <SettingsForm action={saveSeedInboxAction} submit="Save test inbox">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Address" hint="Best is a new Gmail account that is only for this."><Input {...input("address")} type="email" onChange={(e) => typed(e.target.value)} autoComplete="off" /></Field>
            <SecretField key={String(s.password.changedAt)} label="Password" name="seed_inbox_password" view={s.password} locked={locked} hint={isGoogle(v.address) ? "Gmail needs an App Password: Google Account › Security › App passwords" : undefined} />
          </div>
          <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Field label="IMAP server"><Input {...input("host")} placeholder="imap.gmail.com" spellCheck={false} autoCapitalize="none" /></Field>
            <Field label="Port" hint="993 with SSL/TLS, or 143 with STARTTLS"><Input {...input("port")} inputMode="numeric" maxLength={5} className="num" /></Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Inbox folder"><Input {...input("inbox")} spellCheck={false} /></Field>
            <Field label="Spam folder" hint="In Gmail: [Gmail]/Spam. Others often call it Junk."><Input {...input("spam")} spellCheck={false} /></Field>
          </div>
          <Field label="Username (optional)" hint="Empty: the address."><Input name="username" defaultValue={s.seed.username} autoComplete="off" spellCheck={false} /></Field>
        </SettingsForm>
      </Card>
      <Card title="Spamhaus" hint="The most important blocklist. It answers us without an account, unless the server uses a public DNS resolver.">
        <SettingsForm action={saveSpamhausKeyAction} submit="Save key">
          <SecretField key={String(s.key.changedAt)} label="DQS key" name="spamhaus_dqs_key" view={s.key} locked={locked} hint="Optional and free, from spamhaus.com › Data Query Service. Only needed when a spam check says that it couldn't check Spamhaus" />
        </SettingsForm>
      </Card>
    </>
  );
}
