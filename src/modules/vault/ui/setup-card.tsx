"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { Button, Details } from "@/ui/kit";
import { DropdownMenu } from "@/ui/menu";
import { toast } from "@/ui/toast";
import { SECURITY_LABELS } from "../constants";
import { SETUP_LANGUAGES, setupText, type MailSettings, type SetupLanguage } from "../setup-text";

const Server = ({ host, port, security }: { host: string; port: number; security: MailSettings["incomingSecurity"] }) => (
  <span className="wrap-anywhere">{host || <span className="text-hint">Not entered</span>} <span className="type-hint text-muted">port <span className="num">{port}</span> · {SECURITY_LABELS[security]}</span></span>
);

export const MailServers = ({ mail: m }: { mail: MailSettings }) => (
  <Details
    items={[
      [`Incoming (${m.incomingType.toUpperCase()})`, <Server key="i" host={m.incomingHost} port={m.incomingPort} security={m.incomingSecurity} />],
      ["Outgoing (SMTP)", <Server key="o" host={m.outgoingHost} port={m.outgoingPort} security={m.outgoingSecurity} />],
      ["Username", m.username],
    ]}
  />
);

/** The settings as a text for the client, without the password. */
export function CopySetup({ mail }: { mail: MailSettings }) {
  const [done, setDone] = useState(false);
  const copy = async (language: SetupLanguage) => {
    try {
      await navigator.clipboard.writeText(setupText(mail, language));
      setDone(true);
      setTimeout(() => setDone(false), 1500);
      toast.success("Copied, without the password.");
    } catch {
      toast.error("Your browser didn't allow copying.");
    }
  };
  return (
    <DropdownMenu
      align="start"
      trigger={<Button variant="secondary">{done ? <Check /> : <Copy />} Copy setup instructions</Button>}
      groups={[(Object.keys(SETUP_LANGUAGES) as SetupLanguage[]).map((l) => ({ label: SETUP_LANGUAGES[l], onSelect: () => void copy(l) }))]}
    />
  );
}
