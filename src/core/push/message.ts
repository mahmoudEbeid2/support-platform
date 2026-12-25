import { kindDefs, eventDef } from "@/registry";
import { mayAck } from "@/core/events/inbox";
import type { events } from "@/core/events/schema";
import { renderEvent, withoutIcon } from "@/core/events/service";
import type { EventRecord } from "@/core/modules/types";
import type { NewsCategory, NewsSeverity } from "@/core/notifications/categories";
import { can, type CurrentUser } from "@/core/permissions/can";
import { looksSecret } from "@/core/text/looks-secret";

/** Everything a push message says. It shows on locked screens, so it is short and never has what people wrote. */
export interface PushPayload {
  /** Of the notification. */
  id: string;
  title: string;
  body: string;
  category: NewsCategory;
  severity: NewsSeverity;
  /** A page of this app, without the domain. */
  url: string;
  /** The same problem has the same tag, so its next message takes the place of the last one. */
  tag: string;
  /** For "I'm on it" and for "opened". */
  eventId: string | null;
  ack: boolean;
  test?: true;
}

const cut = (text: string, length: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > length ? `${flat.slice(0, length - 1).trimEnd()}…` : flat;
};

type Row = typeof events.$inferSelect;

/** What belongs together for a person: everything about one site being down, one check of a site, one ticket. */
export function tagOf(e: Pick<Row, "id" | "type" | "siteId" | "payload">, category: NewsCategory) {
  if (category === "uptime" && e.siteId) return `uptime:${e.siteId}`;
  if (e.payload.check && e.siteId) return `${e.payload.check}:${e.siteId}`;
  return `event:${e.id}`;
}

export function pushMessage(user: CurrentUser, n: { id: string; escalated: boolean }, e: Row, site: EventRecord["site"], timezone: string): PushPayload | null {
  const def = eventDef(e.module, e.type);
  if (!def || !can(user, def.readPermission, e.siteId ? { siteId: e.siteId } : undefined)) return null;
  const event = { ...e, site };
  const kind = typeof def.kind === "function" ? def.kind(e.payload) : def.kind;
  const own = def.push?.(event) ?? {};
  const category = own.category ?? kindDefs.get(kind ?? "")?.category ?? "system";
  const rendered = renderEvent(e.module, event, timezone);
  const title = own.title ?? withoutIcon(rendered.title);
  const body = own.body ?? [site?.name, rendered.lines[0]].filter(Boolean).join(" · ");
  // Names and titles are typed by people, and someone may have put a password there.
  const safe = (text: string, instead: string) => (looksSecret(text) ? instead : text);
  return {
    id: n.id, category, severity: e.severity,
    title: cut(`${n.escalated ? "Nobody is on it yet: " : ""}${safe(title, "Something new in the app")}`, 120),
    body: cut(safe(body, site?.name ?? ""), 160),
    url: own.url ?? def.path?.(e) ?? (e.siteId ? `/sites/${e.siteId}` : "/dashboard"),
    tag: own.tag ?? tagOf(e, category),
    eventId: e.id,
    ack: !e.ackedAt && !e.resolvedAt && mayAck(user, e.module, e),
  };
}
