import { and, count, eq, gt } from "drizzle-orm";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { events } from "@/core/events/schema";
import { deliver, emitEvent, renderEvent, withoutIcon } from "@/core/events/service";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { emailConfigured, telegramToken } from "@/core/settings/sending";
import { getCoreSettings } from "@/core/settings/service";
import { sites } from "@/core/sites/schema";
import { teams } from "@/core/teams/schema";
import { users, workspaceMembers } from "@/core/users/schema";
import { optionalUuid } from "@/core/validation";
import { CHANNEL_LABELS, type Channel, type NewsCategory, type TicketType } from "./categories";
import { routeNews, type Routed } from "./rules/route";
import { DEMO_SITE, type Sample, sampleEventEmail, sampleNews, SAMPLES } from "./samples";

const MANAGE = "core.settings.manage";
const TESTS_PER_HOUR = 30;

export interface Audience {
  key: string;
  label: string;
  category: NewsCategory;
  /** Each person once, with where it reaches them. */
  people: { name: string; email: string | null; channels: Channel[] }[];
  /** Telegram groups. */
  groups: string[];
  /** It goes to whoever is mentioned, so nobody is known before. */
  mentioned: boolean;
}

const usable = (user: CurrentUser) => SAMPLES.filter((s) => !s.previewOnly && (s.module === "core" || user.enabledModules.has(s.module)));

async function siteOf(user: CurrentUser, siteId: string | null) {
  if (!siteId) return null;
  const [site] = await db.select({ id: sites.id, name: sites.name, domain: sites.domain }).from(sites).where(and(eq(sites.id, siteId), siteScope(user)));
  if (!site) throw new UserError("Site not found.");
  return site;
}

/** The same rules and the same code as the real thing. */
function route(user: CurrentUser, s: Sample, site: Awaited<ReturnType<typeof siteOf>>) {
  const news = sampleNews(s, site ?? DEMO_SITE);
  return routeNews(db, {
    workspaceId: user.workspace.id, siteId: site?.id ?? null, kind: news.kind!, severity: news.severity, permission: news.permission,
    ticketType: news.payload.ticketType as TicketType | undefined,
    daysLeft: typeof news.payload.daysLeft === "number" ? news.payload.daysLeft : undefined,
    // Nobody is mentioned in a sample, so it goes to whoever tries it.
    mentionedIds: s.key === "mention" ? [user.id] : [],
  });
}

function named(to: Omit<Routed, "escalations">, names: Names): Pick<Audience, "people" | "groups"> {
  const people = new Map<string, Audience["people"][number]>();
  const add = (key: string, person: { name: string; email: string | null }, channel: Channel) => {
    const known = people.get(key) ?? { ...person, channels: [] };
    known.channels.push(channel);
    people.set(key, known);
  };
  const member = (test: (m: Names["members"][number]) => boolean) => names.members.find(test);
  for (const p of to.inApp) add(p.id, { name: p.name, email: p.email }, "in_app");
  for (const e of to.emails) {
    const m = member((x) => x.email.toLowerCase() === e);
    add(m?.id ?? e, m ?? { name: e, email: null }, "email");
  }
  const groups: string[] = [];
  for (const c of to.chats) {
    const m = member((x) => x.chat === c);
    if (m) add(m.id, m, "telegram");
    else groups.push(names.teams.find((t) => t.chat === c)?.name ?? (c === names.group ? "The group of the workspace" : c));
  }
  for (const id of to.pushes) {
    const m = member((x) => x.id === id);
    if (m) add(id, m, "push");
  }
  return { people: [...people.values()], groups };
}

type Names = Awaited<ReturnType<typeof loadNames>>;
async function loadNames(workspaceId: string) {
  const [members, teamList, { telegramChatId }] = await Promise.all([
    db.select({ id: users.id, name: users.name, email: users.email, chat: users.telegramChatId }).from(workspaceMembers).innerJoin(users, eq(users.id, workspaceMembers.userId)).where(eq(workspaceMembers.workspaceId, workspaceId)),
    db.select({ name: teams.name, chat: teams.telegramChatId }).from(teams).where(eq(teams.workspaceId, workspaceId)),
    getCoreSettings(db, workspaceId),
  ]);
  return { members: members.map((m) => ({ ...m, name: m.name || m.email })), teams: teamList, group: telegramChatId };
}

/** Who would hear about each kind of news right now. Without a site, whoever is responsible for one is not counted. */
export async function whoHears(user: CurrentUser, site: string | null) {
  authorize(user, MANAGE);
  const [about, names, email, token] = await Promise.all([siteOf(user, optionalUuid.parse(site) ?? null), loadNames(user.workspace.id), emailConfigured(user.workspace.id), telegramToken(user.workspace.id)]);
  const list: Audience[] = await Promise.all(usable(user).map(async (s) => ({
    key: s.key, label: s.label, category: sampleNews(s, DEMO_SITE).category!, mentioned: s.key === "mention",
    ...(s.key === "mention" ? { people: [], groups: [] } : named(await route(user, s, about), names)),
  })));
  return { list, site: about, warnings: { email: !email, bot: !token, group: !names.group } };
}

/** Sends one sample to exactly the people who would get the real thing, and says who that was. */
export async function sendSample(user: CurrentUser, key: string, siteId: string | null) {
  authorize(user, MANAGE);
  const s = usable(user).find((x) => x.key === key);
  if (!s) throw new UserError("Choose what to test.");
  const site = await siteOf(user, optionalUuid.parse(siteId) ?? null);
  const ws = user.workspace;
  const [row] = await db.select({ n: count() }).from(events).where(and(eq(events.workspaceId, ws.id), eq(events.type, "news.sample"), gt(events.createdAt, new Date(Date.now() - 3_600_000))));
  if (row!.n >= TESTS_PER_HOUR) throw new UserError(`That's ${TESTS_PER_HOUR} tests in one hour. Wait a little.`);
  const to = await route(user, s, site);
  const email = await emailConfigured(ws.id);
  const reached = named({ ...to, emails: email ? to.emails : [] }, await loadNames(ws.id));
  if (!reached.people.length && !reached.groups.length) throw new UserError("Nobody would get this. Choose people in the rules, or who is responsible for the site.");
  const news = sampleNews(s, site ?? DEMO_SITE);
  const by = user.name || user.email;
  const mail = sampleEventEmail(s, site ?? DEMO_SITE, { to: "", by, workspace: ws.name, timezone: ws.timezone });
  const shown = renderEvent(s.module, news.event, ws.timezone);
  const icon = shown.title.slice(0, shown.title.length - withoutIcon(shown.title).length);
  const [, tag, about] = mail.subject.match(/^\[(.+?)\] (.*)$/s)!;
  await db.transaction(async (tx) => {
    const dedupeKey = `news.sample:${crypto.randomUUID()}`;
    await emitEvent(tx, {
      workspaceId: ws.id, siteId: site?.id, module: "core", type: "news.sample", dedupeKey, to: [],
      payload: { kind: news.kind, severity: news.severity, title: `${icon}Test: ${withoutIcon(shown.title)}`, lines: [`${by} is testing who hears about this. Nothing is wrong.`, ...shown.lines], tag: `Test: ${tag}`, about, facts: mail.facts },
    });
    const [event] = await tx.select().from(events).where(and(eq(events.workspaceId, ws.id), eq(events.dedupeKey, dedupeKey)));
    await deliver(tx, event!, news.kind!, email ? to : { ...to, emails: [] }, { now: true });
  });
  return `Sent to ${[...reached.people.map((p) => `${p.name} (${p.channels.map((c) => CHANNEL_LABELS[c].toLowerCase()).join(", ")})`), ...reached.groups.map((g) => `${g} (Telegram)`)].join(", ")}.${email ? "" : " Email isn't set up, so no emails went out."}`;
}
