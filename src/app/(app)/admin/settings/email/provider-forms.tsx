"use client";

import { useState } from "react";
import type { EmailProvider, Sender, SmtpConfig } from "@/core/notifications/email/config";
import type { FieldView, SecretView } from "@/core/settings/sending";
import { saveProviderAction, testEmailAction } from "@/core/settings/sending-actions";
import { ActionForm, SettingsForm } from "@/ui/form";
import { Button, Field, Input, Select } from "@/ui/kit";
import { SecretField, SourceNote } from "../sending-parts";
import { PRESETS } from "./presets";

type Fields<T> = Record<keyof T, FieldView>;
type SmtpFields = Omit<SmtpConfig, "password">;

const SECURITY_LABEL = { ssl: "SSL/TLS", starttls: "STARTTLS", none: "None" };

const domainOf = (address: string) => address.split("@")[1]?.trim() ?? "";

export function SmtpForm({ fields, secret, locked }: { fields: Fields<SmtpFields>; secret: SecretView; locked: boolean }) {
  const [v, setV] = useState(() => Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.value])) as Record<keyof SmtpFields, string>);
  const [preset, setPreset] = useState("");
  const chosen = PRESETS.find((p) => p.key === preset);
  const domain = (values: typeof v) => domainOf(values.fromAddress || values.username || fields.fromAddress.env || fields.username.env);
  const hostFor = (key: string, values: typeof v) => {
    const host = PRESETS.find((p) => p.key === key)?.host ?? "";
    return host.includes("<domain>") ? (domain(values) ? host.replace("<domain>", domain(values)) : "") : host;
  };
  const pick = (key: string) => {
    const p = PRESETS.find((x) => x.key === key);
    setPreset(key);
    if (p?.port) setV({ ...v, host: hostFor(key, v), port: p.port, security: p.security });
  };
  const change = (key: keyof SmtpFields, value: string) => {
    const next = { ...v, [key]: value };
    // The host of the own domain follows the address, until someone changes it.
    if (chosen?.host.includes("<domain>") && key !== "host" && v.host === hostFor(preset, v)) next.host = hostFor(preset, next);
    setV(next);
  };
  const input = (key: keyof SmtpFields) => ({ name: key, value: v[key], placeholder: fields[key].env || undefined, onChange: (e: { target: { value: string } }) => change(key, e.target.value) });
  const from = (key: keyof SmtpFields) => <SourceNote source={fields[key].source} />;
  return (
    <SettingsForm action={saveProviderAction.bind(null, "smtp")} submit="Save SMTP">
      <Field label="Start from" hint={chosen?.note ?? "Fills in the host, the port and the security. You can change them after."}>
        <Select value={preset} onChange={(e) => pick(e.target.value)}>
          <option value="">Choose your email company…</option>
          {PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
        </Select>
      </Field>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <Field label="Host" hint={from("host")}><Input {...input("host")} placeholder={fields.host.env || "mail.example.com"} spellCheck={false} autoCapitalize="none" /></Field>
        <Field label="Port" hint={from("port")}><Input {...input("port")} placeholder={fields.port.env || "465"} inputMode="numeric" maxLength={5} className="num" /></Field>
        <Field label="Security" hint={v.security === "none" ? "Not safe: the password can be read on the way." : from("security")}>
          <Select {...input("security")}>
            <option value="">{fields.security.env ? `${SECURITY_LABEL[fields.security.env as "ssl"]} (server env)` : "By the port"}</option>
            {Object.entries(SECURITY_LABEL).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </Select>
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Username" hint={from("username")}><Input {...input("username")} autoComplete="off" spellCheck={false} autoCapitalize="none" /></Field>
        <SecretField key={String(secret.changedAt)} label="Password" name="smtp_password" view={secret} locked={locked} />
      </div>
      <SenderInputs fields={fields} props={input} />
    </SettingsForm>
  );
}

export function ResendForm({ fields, secret, locked }: { fields: Fields<Sender>; secret: SecretView; locked: boolean }) {
  return (
    <SettingsForm action={saveProviderAction.bind(null, "resend")} submit="Save Resend">
      <SecretField key={String(secret.changedAt)} label="API key" name="resend_api_key" view={secret} locked={locked} hint="From resend.com › API Keys" />
      <SenderInputs fields={fields} props={(key) => ({ name: key, defaultValue: fields[key].value, placeholder: fields[key].env || undefined })} />
    </SettingsForm>
  );
}

const SenderInputs = ({ fields, props }: { fields: Fields<Sender>; props: (key: keyof Sender) => object }) => (
  <div className="grid gap-4 sm:grid-cols-2">
    <Field label="From name" hint={<SourceNote source={fields.fromName.source} />}><Input {...props("fromName")} maxLength={100} /></Field>
    <Field label="From address" hint={<SourceNote source={fields.fromAddress.source} />}><Input type="email" {...props("fromAddress")} /></Field>
    <Field label="Reply to (optional)" hint={fields.replyTo.source ? <SourceNote source={fields.replyTo.source} /> : "Empty: answers go to the from address."}><Input type="email" {...props("replyTo")} /></Field>
  </div>
);

export function TestEmail({ provider, me }: { provider: EmailProvider; me: string }) {
  const [open, setOpen] = useState(false);
  if (!open) return <Button variant="secondary" onClick={() => setOpen(true)}>Send test email</Button>;
  return (
    <div className="rounded-control border border-line bg-surface-2 p-4">
      <ActionForm action={testEmailAction.bind(null, provider)} submit="Send test" pendingLabel="Sending…" variant="secondary" footer={<Button variant="ghost" onClick={() => setOpen(false)}>Close</Button>}>
        <Field label="Send it to" hint="Uses the saved settings, and only this provider."><Input name="to" type="email" defaultValue={me} required /></Field>
      </ActionForm>
    </div>
  );
}
