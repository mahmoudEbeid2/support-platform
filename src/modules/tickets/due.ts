import { and, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/core/db/client";
import { localDay } from "@/core/validation";
import { workspaces } from "@/core/workspaces/schema";
import { notifyPeople, turnOf } from "./notify";
import { ticketPeople } from "./people";
import { tickets } from "./schema";

const DAY = 86_400_000;

/** Once a day: tells whoever has the turn that a ticket is due tomorrow, or that it was due yesterday. */
export async function remindDue(workspaceId: string, now = new Date()) {
  const [workspace] = await db.select({ timezone: workspaces.timezone }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const today = new Date(`${localDay(now, workspace!.timezone)}T00:00:00Z`).getTime();
  const [tomorrow, yesterday] = [new Date(today + DAY), new Date(today - DAY)];
  const due = await db.select().from(tickets).where(and(eq(tickets.workspaceId, workspaceId), ne(tickets.status, "done"), inArray(tickets.dueAt, [tomorrow, yesterday])));
  for (const t of due) {
    const news = t.dueAt!.getTime() > today ? { kind: "due" as const, title: "Due tomorrow:" } : { kind: "overdue" as const, title: "Overdue since yesterday:" };
    await db.transaction(async (tx) => {
      const people = await ticketPeople(tx, workspaceId, t.siteId);
      await notifyPeople(tx, t, people, { actorId: null, text: "", group: false, about: news, news: [{ userId: turnOf(t), ...news }] });
    });
  }
  return { processed: due.length, errors: [] };
}
