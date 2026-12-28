"use client";

import { Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import type { Audience } from "@/core/notifications/audience";
import { CHANNEL_LABELS } from "@/core/notifications/categories";
import { sendSampleAction } from "@/core/notifications/sample-actions";
import { ActionButton } from "@/ui/form";
import { Badge, Card, Field, Select } from "@/ui/kit";
import { NewsIcon } from "@/ui/news";

/** Who would hear about each kind of news right now, by name. */
export function AudienceCard({ list, siteId, sites }: { list: Audience[]; siteId: string | null; sites: { id: string; name: string; domain: string }[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Card title="Who gets it right now" hint="Worked out from the rules, who is responsible, and what each person switched off">
      <div className="space-y-4" aria-busy={pending}>
        <Field label="For the site" hint={siteId ? "With whoever is responsible for this site." : "Whoever is responsible for one site only counts when you choose that site."}>
          <Select value={siteId ?? ""} disabled={pending} onChange={(e) => start(() => router.replace(e.target.value ? `?site=${e.target.value}#who` : "?#who", { scroll: false }))}>
            <option value="">No site in particular</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name === s.domain ? s.domain : `${s.name} · ${s.domain}`}</option>)}
          </Select>
        </Field>
        <ul className="divide-y divide-line">
          {list.map((a) => {
            const nobody = !a.mentioned && !a.people.length && !a.groups.length;
            return (
              <li key={a.key} className="grid gap-x-4 gap-y-2 py-4 first:pt-0 last:pb-0 sm:grid-cols-[13rem_minmax(0,1fr)_auto]">
                <p className="type-label flex items-start gap-2"><NewsIcon category={a.category} className="mt-0.5" /> {a.label}</p>
                <div className="min-w-0 space-y-1.5">
                  {a.mentioned && <p className="text-muted">Whoever is mentioned. The test goes to you.</p>}
                  {nobody && <Badge tone="bad">Nobody gets this</Badge>}
                  {a.people.map((p) => (
                    <p key={`${p.name} ${p.email}`} className="wrap-anywhere"><span className="type-label">{p.name}</span>{p.email && p.email !== p.name && <span className="type-hint text-muted"> {p.email}</span>} <span className="type-hint text-hint">· {p.channels.map((c) => CHANNEL_LABELS[c]).join(", ")}</span></p>
                  ))}
                  {a.groups.map((g) => <p key={g}><span className="type-label">{g}</span> <span className="type-hint text-hint">· Telegram group</span></p>)}
                </div>
                {!nobody && <div><ActionButton action={sendSampleAction.bind(null, a.key, siteId)} title={`Send a test: ${a.label}?`} confirm={a.mentioned ? "Only you get it." : `It goes to ${[...a.people.map((p) => p.name), ...a.groups].join(", ")}. It says that it is a test.`}><Send /> Send a test</ActionButton></div>}
              </li>
            );
          })}
        </ul>
      </div>
    </Card>
  );
}
