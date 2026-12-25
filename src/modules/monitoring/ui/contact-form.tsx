"use client";

import { ScanSearch } from "lucide-react";
import { useState } from "react";
import { SettingsForm } from "@/ui/form";
import { Button, Card, Field, Notice, Textarea } from "@/ui/kit";
import { saveContactInfoAction, suggestContactInfoAction } from "../contact/actions";
import { CONTACT_KINDS, type ContactKind, type ContactValues } from "../contact/kinds";

const FIELDS: Record<ContactKind, { label: string; hint?: string; rows: number; placeholder?: string }> = {
  email: { label: "Emails", hint: "One per line.", rows: 3, placeholder: "info@example.com" },
  phone: { label: "Phones", hint: "One per line, with the country code.", rows: 3, placeholder: "+44 20 7946 0000" },
  whatsapp: { label: "WhatsApp", hint: "Empty: the phones above are used.", rows: 2, placeholder: "+44 7700 900000" },
  social: { label: "Social links", hint: "One per line. Only these networks are compared.", rows: 4, placeholder: "https://instagram.com/example" },
  address: { label: "Address", rows: 2 },
};

/** The right values of a site. */
export function ContactForm({ siteId, values, suggested }: { siteId: string; values: ContactValues; /** Found when the site was added. */ suggested: ContactValues | null }) {
  const [text, setText] = useState(() => Object.fromEntries(CONTACT_KINDS.map((k) => [k, (suggested ?? values)[k].join("\n")])) as Record<ContactKind, string>);
  const [looking, setLooking] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const fill = async () => {
    setLooking(true);
    const { value, error } = await suggestContactInfoAction(siteId).catch(() => ({ value: undefined, error: "We couldn't read the site. Try again." }));
    setLooking(false);
    if (!value) return setNote({ tone: "error", text: error ?? "We couldn't read the site. Try again." });
    let added = 0;
    const next = { ...text };
    for (const kind of CONTACT_KINDS) {
      const have = text[kind].split("\n").map((l) => l.trim()).filter(Boolean);
      // What someone wrote stays. A site has one address.
      const more = kind === "address" && have.length ? [] : value.values[kind].filter((v) => !have.includes(v));
      added += more.length;
      next[kind] = [...have, ...more].join("\n");
    }
    setText(next);
    const where = value.pages === 1 ? "the homepage" : `the homepage and ${value.pages - 1} contact page${value.pages === 2 ? "" : "s"}`;
    setNote({ tone: "ok", text: added ? `We found ${added} value${added === 1 ? "" : "s"} on ${where}. Take out what is wrong, then save.` : `Nothing new on ${where}.` });
  };
  return (
    <section id="contact-info" className="scroll-mt-20">
      <Card title="Contact info" hint="The right values. Every night all pages of the site are compared with them." actions={<Button variant="secondary" disabled={looking} onClick={fill}><ScanSearch /> {looking ? "Reading the site…" : "Fill from site"}</Button>}>
        <SettingsForm action={saveContactInfoAction.bind(null, siteId)} submit="Save contact info">
          {suggested && <Notice tone="warn">Suggested, not confirmed: we found these on the site. Take out what is wrong, then save. Until then nothing is compared with them.</Notice>}
          {note && <Notice tone={note.tone}>{note.text}</Notice>}
          <div className="grid gap-4 sm:grid-cols-2">
            {(["email", "phone", "whatsapp", "social"] as const).map((k) => (
              <Field key={k} label={FIELDS[k].label} hint={FIELDS[k].hint}><Textarea name={k} dir="ltr" rows={FIELDS[k].rows} placeholder={FIELDS[k].placeholder} value={text[k]} onChange={(e) => setText({ ...text, [k]: e.target.value })} /></Field>
            ))}
          </div>
          <Field label="Address"><Textarea name="address" dir="auto" rows={2} maxLength={300} value={text.address} onChange={(e) => setText({ ...text, address: e.target.value })} /></Field>
        </SettingsForm>
      </Card>
    </section>
  );
}
