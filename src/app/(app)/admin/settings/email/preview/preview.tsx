"use client";

import { Send } from "lucide-react";
import { useState } from "react";
import type { previewEmails } from "@/core/notifications/preview";
import { sendPreviewAction } from "@/core/notifications/sample-actions";
import { ActionButton } from "@/ui/form";
import { Card, Field, Select } from "@/ui/kit";
import { Segmented } from "@/ui/segmented";

export function Preview({ emails, me }: { emails: ReturnType<typeof previewEmails>; me: string }) {
  const [key, setKey] = useState(emails[0]!.key);
  const [as, setAs] = useState<"computer" | "phone" | "text">("computer");
  const email = emails.find((e) => e.key === key)!;
  return (
    <Card title="How it looks" hint={`Subject: ${email.subject}`} actions={<ActionButton action={sendPreviewAction.bind(null, key)}><Send /> Send me this sample</ActionButton>}>
      <div className="space-y-4">
        <div className="grid items-end gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
          <Field label="Email" hint={`The sample goes to ${me} only.`}><Select value={key} onChange={(e) => setKey(e.target.value)}>{emails.map((e) => <option key={e.key} value={e.key}>{e.label}</option>)}</Select></Field>
          <Segmented label="Show it as" value={as} onChange={setAs} options={[{ value: "computer", label: "Computer" }, { value: "phone", label: "Phone" }, { value: "text", label: "Plain text" }]} />
        </div>
        {as === "text"
          ? <pre dir="auto" className="type-body overflow-x-auto rounded-control border border-line bg-surface-2 p-4 whitespace-pre-wrap wrap-anywhere text-fg-2">{email.text}</pre>
          // No scripts, no forms and no links out of it.
          : <iframe key={`${key} ${as}`} title={`Preview: ${email.label}`} sandbox="" srcDoc={email.html} className={`mx-auto block h-[44rem] rounded-control border border-line ${as === "phone" ? "w-full max-w-[390px]" : "w-full"}`} />}
      </div>
    </Card>
  );
}
