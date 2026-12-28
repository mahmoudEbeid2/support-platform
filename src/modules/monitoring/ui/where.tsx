"use client";

import { Clock, CircleCheck, CircleX, Globe, Paperclip, RotateCw } from "lucide-react";
import type { ReactNode } from "react";
import type { FormState } from "@/core/actions";
import { ActionButton, useAction } from "@/ui/form";
import { Badge, Button, Card, Numbers, Table } from "@/ui/kit";
import { DropdownMenu } from "@/ui/menu";
import type { Where } from "../spread/service";
import { spreadCounts, spreadSummary, whereRows, type SpreadState } from "../spread/words";
import type { PlaceState } from "../reach/words";

const DNS = { same: { tone: "ok", icon: CircleCheck, label: "Same" }, different: { tone: "bad", icon: CircleX, label: "Different" }, none: { tone: "off", icon: Clock, label: "No answer" } } as const satisfies Record<SpreadState, object>;
const OPENS = { up: { tone: "ok", icon: CircleCheck, label: "Opens" }, down: { tone: "bad", icon: CircleX, label: "Doesn't open" }, unknown: { tone: "off", icon: Clock, label: "No answer" } } as const satisfies Record<PlaceState, object>;
const time = (ms: number | null) => (ms === null ? "–" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/** Each place once: what DNS says there, and whether the site opens. */
export function WhereTable({ dns, reach }: Pick<Where, "dns" | "reach">) {
  const rows = whereRows(dns?.result ?? null, reach?.places ?? []);
  const opens = rows.some((r) => r.opens);
  const ms = (name: string) => dns?.result.rows.find((x) => x.name === name)?.ms ?? null;
  return (
    <Table head={["Location", "DNS", ...(opens ? ["Opens"] : []), { label: "Time", className: "max-sm:hidden" }]}>
      {rows.map((r) => (
        <tr key={r.place}>
          <td className="wrap-anywhere">{r.place}</td>
          <td>
            {r.dns.length ? (
              <ul className="space-y-1.5">
                {r.dns.map((d) => (
                  <li key={d.name} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <Badge tone={DNS[d.state].tone} icon={DNS[d.state].icon}>{DNS[d.state].label}</Badge>
                    <span className="type-hint text-muted">{d.name}</span>
                    {d.state === "different" && <span className="num type-hint break-all text-bad-text">{d.got.slice(0, 3).join(", ") || "no address"}</span>}
                  </li>
                ))}
              </ul>
            ) : <span className="text-hint">–</span>}
          </td>
          {opens && (
            <td>{r.opens ? <><Badge tone={OPENS[r.opens.state].tone} icon={OPENS[r.opens.state].icon}>{OPENS[r.opens.state].label}</Badge>{r.opens.state !== "up" && <p className="type-hint text-hint wrap-anywhere">{r.opens.note}</p>}{r.opens.tls === true && <p className="type-hint text-hint">Certificate OK</p>}</> : <span className="text-hint">–</span>}</td>
          )}
          <td className="num whitespace-nowrap max-sm:hidden">{r.opens ? time(r.opens.ms) : time(r.dns.map((d) => ms(d.name)).find((x) => x !== null) ?? null)}</td>
        </tr>
      ))}
    </Table>
  );
}

const ExtraRecords = ({ more }: { more: NonNullable<NonNullable<Where["dns"]>["result"]["more"]> }) => (
  <ul className="space-y-2">
    {more.map((m) => {
      const wrong = m.rows.filter((r) => r.state === "different");
      const heard = m.rows.filter((r) => r.state !== "none").length;
      return (
        <li key={m.type} className="text-fg-2">
          <span className="type-label">{m.type === "MX" ? "Email servers (MX)" : "Name servers (NS)"}</span>{" "}
          <Numbers>{!heard ? "No DNS server answered" : wrong.length ? `${wrong.length} of ${heard} say something else: ${wrong.map((r) => `${r.name} (${r.got.slice(0, 2).join(", ") || "none"})`).join(", ")}` : "Same everywhere"}</Numbers>
          <p className="num type-hint break-all text-hint">{m.expected.join(", ") || "none"}</p>
        </li>
      );
    })}
  </ul>
);

export interface WhereActions {
  check?: () => Promise<FormState>;
  /** Also the email and name servers. */
  checkMore?: () => Promise<FormState>;
  /** These other answers are on purpose. */
  accept?: () => Promise<FormState>;
  attach?: (ticket: number) => Promise<FormState>;
  tickets?: { number: number; title: string }[];
}

/** "Where does it work?": DNS and opening it, place by place. */
export function WhereCard({ where: { dns, reach, external }, checked, check, checkMore, accept, attach, tickets = [] }: { where: Where; /** When, for people. */ checked: ReactNode } & WhereActions) {
  const [pending, run] = useAction();
  const summary = dns && spreadSummary(dns.result, dns.changedAt, Date.parse(dns.at));
  const places = reach?.places.filter((p) => p.state !== "unknown") ?? [];
  const up = places.filter((p) => p.state === "up").length;
  const expected = dns?.result.expected[0];
  return (
    <Card
      id="where" title={<span className="inline-flex items-center gap-2"><Globe size={16} aria-hidden /> Where does it work?</span>} hint={checked}
      actions={(
        <div className="flex flex-wrap gap-2">
          {attach && dns && tickets.length > 0 && <DropdownMenu trigger={<Button variant="ghost" disabled={pending}><Paperclip /> Attach to a ticket</Button>} groups={[tickets.map((t) => ({ label: `#${t.number} ${t.title}`, onSelect: () => run(() => attach(t.number), `Attached to #${t.number}.`) }))]} />}
          {check && <ActionButton action={check} done="Checked."><RotateCw /> {dns ? "Check again" : "Check now"}</ActionButton>}
        </div>
      )}
    >
      {!dns ? <p className="text-muted">Not checked yet. It is checked once a day.</p> : (
        <div className="space-y-4">
          <div className="space-y-1">
            <p className="flex flex-wrap items-center gap-2"><Badge tone={summary!.tone} icon={summary!.tone === "ok" ? CircleCheck : Clock}>DNS</Badge><span className="type-label wrap-anywhere"><Numbers>{summary!.text}</Numbers></span></p>
            {summary!.hint && <p className="type-hint text-hint"><Numbers>{summary!.hint}</Numbers></p>}
            {places.length > 0 && <p className="flex flex-wrap items-center gap-2"><Badge tone={up === places.length ? "ok" : up ? "warn" : "bad"} icon={up === places.length ? CircleCheck : CircleX}>Opens</Badge><span className="type-label"><Numbers>{`In ${up} of ${places.length} places`}</Numbers></span></p>}
          </div>
          <WhereTable dns={dns} reach={reach} />
          {expected && <p className="type-hint text-hint">{expected.host} should point to <span className="num break-all">{[...(expected.a.length ? [] : expected.cname), ...expected.a, ...expected.aaaa].join(", ") || "nothing"}</span>{expected.from === "baseline" ? ", as it did before. Its own DNS servers didn't answer." : expected.from === "ours" ? ", says our DNS server. Its own ones didn't answer." : ", say its own DNS servers."}</p>}
          {dns.result.more && <ExtraRecords more={dns.result.more} />}
          <div className="flex flex-wrap items-center gap-2">
            {checkMore && !dns.result.more && <ActionButton variant="ghost" action={checkMore} done="Checked.">Check email and name servers too</ActionButton>}
            {accept && spreadCounts(dns.result).other.length > 0 && <ActionButton variant="ghost" action={accept} title="Are these answers fine?" confirm="Use this when the site has a server in each country, or is behind a network that does this. We won't warn about these addresses again.">These answers are fine</ActionButton>}
          </div>
          {!external && <p className="type-hint text-hint">Only DNS is checked in other places. An Owner can also turn on opening the site from other countries, in Settings.</p>}
        </div>
      )}
    </Card>
  );
}
