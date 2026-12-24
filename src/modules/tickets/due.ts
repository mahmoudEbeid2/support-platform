import { and, eq, ne } from "drizzle-orm";
import { db } from "@/core/db/client";
import { localDay } from "@/core/validation";
import { workspaces } from "@/core/workspaces/schema";
import { notifyPeople, turnOf } from "./notify";
import { ticketPeople } from "./people";
import { tickets } from "./schema";

/** Once a day: tells whoever has the turn that a ticket is due tomorrow. */
export async function remindDue(workspaceId: string, now = new Date()) {
  const [workspace] = await db.select({ timezone: workspaces.timezone }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const tomorrow = new Date(`${localDay(now, workspace!.timezone)}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const due = await db.select().from(tickets).where(and(eq(tickets.workspaceId, workspaceId), ne(tickets.status, "done"), eq(tickets.dueAt, tomorrow)));
  for (const t of due) {
    await db.transaction(async (tx) => {
      const people = await ticketPeople(tx, workspaceId, t.siteId);
      await notifyPeople(tx, t, people, { actorId: null, text: "", group: false, news: [{ userId: turnOf(t), kind: "due", title: "Due tomorrow:" }] });
    });
  }
  return { processed: due.length, errors: [] };
}
