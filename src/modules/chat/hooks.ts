import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/core/db/client";
import type { ModuleHooks, SiteData, TicketFacts } from "@/core/modules/types";
import { sites } from "@/core/sites/schema";
import { messagePath, type TicketCard } from "./constants";
import { chatAttachments, chatMessages, chatReactions, chatReads } from "./schema";
import { addNote, nextRev, tellChat } from "./service";

const cardOf = (t: TicketFacts, by: string | null): TicketCard => ({ type: "ticket", id: t.id, number: t.number, title: t.title, status: t.status, priority: t.priority, ticketType: t.type, assignee: t.assignee, by });
/** Without the title: whoever reads the chat may not read the tickets. */
const words = (t: TicketFacts, what: string) => `[#${t.number}](/tickets/${t.number}) ${what}`;

/** Every ticket has a card in the channel of its site, which always shows how the ticket is now. */
async function ticketOpened(tx: Tx, t: TicketFacts, actor: { id: string; name: string } | null, fromMessage: string | null, link: Parameters<NonNullable<ModuleHooks["ticketOpened"]>>[4]) {
  // A message has an author. For the monitor it is only written down, and never shown.
  const authorId = actor?.id ?? t.standIn;
  if (!authorId) return;
  const [from] = fromMessage ? await tx.select({ id: chatMessages.id, siteId: chatMessages.siteId }).from(chatMessages).where(and(eq(chatMessages.id, fromMessage), eq(chatMessages.workspaceId, t.workspaceId))) : [];
  const here = from && from.siteId === t.siteId;
  const card = await addNote(tx, { workspaceId: t.workspaceId, authorId, siteId: t.siteId, body: words(t, "New ticket"), data: cardOf(t, actor?.name ?? null), replyToId: here ? from.id : null });
  if (!from) {
    const [site] = t.siteId ? await tx.select({ name: sites.name }).from(sites).where(eq(sites.id, t.siteId)) : [];
    await link({ kind: "chat", refId: card.id, title: `#${site?.name ?? "General"}`, href: messagePath(t.siteId, card.seq) });
  }
  // The message is in another channel, where people should see that something happens too.
  if (from && !here) await addNote(tx, { workspaceId: t.workspaceId, authorId, siteId: from.siteId, body: `opened ticket #${t.number} from a message`, replyToId: from.id });
}

async function ticketChanged(tx: Tx, t: TicketFacts, actor: { id: string; name: string } | null, done: boolean) {
  const mine = and(eq(chatMessages.workspaceId, t.workspaceId), sql`${chatMessages.data}->>'type' = 'ticket'`, sql`${chatMessages.data}->>'id' = ${t.id}`);
  const cards = await tx.select({ id: chatMessages.id, data: chatMessages.data }).from(chatMessages).where(mine);
  for (const c of cards) {
    const next = cardOf(t, (c.data as TicketCard).by);
    if (JSON.stringify(sorted(next)) === JSON.stringify(sorted(c.data as TicketCard))) continue;
    await tx.update(chatMessages).set({ data: next, rev: await nextRev(tx, t.workspaceId) }).where(eq(chatMessages.id, c.id));
  }
  const authorId = actor?.id ?? t.standIn;
  if (done && authorId) {
    const by = actor?.name ?? null;
    await addNote(tx, { workspaceId: t.workspaceId, authorId, siteId: t.siteId, body: words(t, `marked done by ${by ?? "the monitor"}`), data: { type: "ticket_done", id: t.id, number: t.number, by } });
  } else if (cards.length) await tellChat(tx, t.workspaceId);
}
/** The database keeps the keys in an order of its own. */
const sorted = (c: TicketCard) => Object.entries(c).sort(([a], [b]) => a.localeCompare(b));

const siteData: SiteData = {
  rows({ id }) {
    const ours = db.select({ id: chatMessages.id }).from(chatMessages).where(eq(chatMessages.siteId, id));
    return [
      { table: chatReactions, where: inArray(chatReactions.messageId, ours) },
      { table: chatAttachments, where: inArray(chatAttachments.messageId, ours), what: "Chat files", files: chatAttachments.storageKey },
      { table: chatMessages, where: eq(chatMessages.siteId, id), what: "Messages of the chat channel" },
      { table: chatReads, where: eq(chatReads.channel, id) },
    ];
  },
  async unlink(tx, { id }) {
    const ours = tx.select({ id: chatMessages.id }).from(chatMessages).where(eq(chatMessages.siteId, id));
    await tx.update(chatMessages).set({ replyToId: null }).where(and(inArray(chatMessages.replyToId, ours), or(isNull(chatMessages.siteId), ne(chatMessages.siteId, id))));
  },
};
/** Their cards in other channels stay as plain words. */
const ticketsDeleted = (tx: Tx, ids: string[]) => tx.update(chatMessages).set({ data: null }).where(inArray(sql`${chatMessages.data}->>'id'`, ids));

export const chatHooks: ModuleHooks = { key: "chat", ticketOpened, ticketChanged, siteData, ticketsDeleted };
