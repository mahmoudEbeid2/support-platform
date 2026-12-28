import { eventDef, kindDefs } from "@/registry";
import { withoutIcon } from "@/core/events/service";
import type { EventRecord, RenderedEvent } from "@/core/modules/types";
import { CATEGORY_LABELS, type NewsCategory } from "../categories";
import type { Email, Tone } from "./template";

export interface EmailContext {
  to: string;
  workspace: string;
  timezone: string;
  link(path: string): string;
  /** The rule that sent it here. */
  reason?: string | null;
  escalated?: boolean;
}

/** "Since: 28 Dec 10:00" goes into the table. */
const FACT = /^([A-Z][A-Za-z' ]{1,24}): (\S.*)$/s;
const WORDS = { critical: "Critical", warning: "Warning", info: "For your information" };
const whyOf = (reason: string | null | undefined, workspace: string) =>
  !reason ? `You got this because this address hears about ${workspace}.`
  : reason === "The alert list" ? `You got this because this address is on the alert list of ${workspace}.`
  : `You got this because of the rule “${reason}”.`;

/** The email of an event. The event can say more about itself with `mail`; the rest is the same for all of them. */
export function eventEmail(module: string, e: EventRecord, rendered: RenderedEvent, c: EmailContext): Email {
  const def = eventDef(module, e.type);
  const date = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: c.timezone, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(d).replace(",", "");
  const own = def?.mail?.(e) ?? {};
  const kind = typeof def?.kind === "function" ? def.kind(e.payload) : def?.kind;
  const category: NewsCategory = own.category ?? kindDefs.get(kind ?? "")?.category ?? "system";
  const problem = def?.problem?.({ ...e, siteId: e.site?.id ?? null }, { now: e.createdAt, date });
  const title = withoutIcon(rendered.title);
  const tone: Tone = /^(🟢|✅)/u.test(rendered.title) ? "ok" : e.severity;
  const facts: [string, string][] = own.facts ? [...own.facts] : [];
  const words: string[] = [];
  if (own.lines) words.push(...own.lines);
  else {
    if (problem) {
      words.push(problem.text);
      facts.push(["What happened", problem.title.split(" · ")[0]!]);
    }
    for (const line of rendered.lines) {
      const [, label, value] = line.match(FACT) ?? [];
      // The site has a row of its own, and the problem says its check in better words.
      if (label === "Site" || (problem && label === "Check")) continue;
      if (label && !own.facts) facts.push([label, value!]);
      else words.push(line);
    }
  }
  const has = (label: string) => facts.some(([l]) => l === label);
  if (e.site && !has("Site")) facts.unshift(["Site", e.site.name === e.site.domain ? e.site.domain : `${e.site.name} · ${e.site.domain}`]);
  if (e.severity !== "info" && !has("How bad")) facts.push(["How bad", WORDS[e.severity]]);
  const about = own.about ?? title;
  return {
    to: c.to, category, tone, facts, lines: words, actions: rendered.actions, pages: rendered.pages, workspace: c.workspace,
    subject: `[${c.escalated ? "Nobody is on it: " : ""}${own.tag ?? CATEGORY_LABELS[category].label}] ${about}`.replace(/\s+/g, " ").slice(0, 200),
    title: `${c.escalated ? "Nobody is on it yet: " : ""}${title}`,
    why: whyOf(c.reason, c.workspace), preferences: c.link("/account#notifications"),
  };
}
