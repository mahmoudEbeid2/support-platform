import { expect, it, vi } from "vitest";
import { pool } from "@/core/db/client";
import { localDay } from "@/core/validation";
import { setSitePeople } from "@/core/sites/service";
import { openBySite, openByType } from "@/modules/tickets/open";
import { createTicket, updateTicket } from "@/modules/tickets/service";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

const DAY = 86_400_000;
/** As the workspace counts days, which is another one than in UTC around midnight. */
const day = (n: number) => localDay(new Date(Date.now() + n * DAY), "Africa/Cairo");

it("counts the open tickets of each site by type, in one query", async () => {
  const ws = await setupWorkspace();
  const owner = await reload(ws.owner.ctx);
  const [a, b, empty] = [await addSite(owner, `${unique("a")}.com`), await addSite(owner, `${unique("b")}.com`), await addSite(owner, `${unique("c")}.com`)];
  const make = (siteId: string | null, type: "design" | "technical" | "content" | "domain" | "other", extra = {}) => createTicket(owner, { siteId, type, title: `${type} work`, ...extra });
  const d1 = await make(a.id, "design");
  const d2 = await make(a.id, "design", { priority: "urgent" });
  await make(a.id, "technical", { dueAt: day(-2) });
  // Due today isn't late yet.
  await make(b.id, "domain", { dueAt: day(0) });
  await make(null, "other");

  const queries = vi.spyOn(pool, "query");
  const open = (await openBySite(owner))!;
  expect(queries).toHaveBeenCalledTimes(1);
  queries.mockRestore();
  expect(open[a.id]).toMatchObject({ total: 3, urgent: 1, overdue: 1, types: [{ type: "design", count: 2, urgent: 1, overdue: 0 }, { type: "technical", count: 1, urgent: 0, overdue: 1 }] });
  // The urgent one first.
  expect(open[a.id]!.types[0]!.named).toEqual([{ number: d2.number, title: "design work" }, { number: d1.number, title: "design work" }]);
  expect(open[b.id]).toMatchObject({ total: 1, overdue: 0 });
  expect(open[empty.id]).toBeUndefined();
  expect(openByType(open).map((t) => [t.type, t.count])).toEqual([["design", 2], ["technical", 1], ["domain", 1]]);

  // Another type, and done.
  await updateTicket(owner, d1.number, { type: "content" });
  await updateTicket(owner, d2.number, { status: "done" });
  expect((await openBySite(owner, a.id))![a.id]!.types.map((t) => [t.type, t.count])).toEqual([["technical", 1], ["content", 1]]);
  await updateTicket(owner, d2.number, { status: "in_progress" });
  expect((await openBySite(owner, a.id))![a.id]).toMatchObject({ total: 3, urgent: 1 });
});

it("names at most five, and only sites that this person sees", async () => {
  const ws = await setupWorkspace();
  const owner = await reload(ws.owner.ctx);
  const [mine, other] = [await addSite(owner, `${unique("m")}.com`), await addSite(owner, `${unique("o")}.com`)];
  for (let i = 0; i < 7; i++) await createTicket(owner, { siteId: mine.id, type: "content", title: `T${i}` });
  await createTicket(owner, { siteId: other.id, type: "content", title: "Hidden" });
  const { ctx } = await ws.add("developer");
  await setSitePeople(owner, mine.id, [{ userId: ctx.id, responsibilities: ["content"] }]);
  const limited = { ...(await reload(ctx)), siteScope: "assigned" as const, siteIds: new Set([mine.id]) };
  const open = (await openBySite(limited))!;
  expect(Object.keys(open)).toEqual([mine.id]);
  expect(open[mine.id]!.types[0]).toMatchObject({ count: 7, named: expect.objectContaining({ length: 5 }) });
  const blind = { ...limited, permissions: new Set([...limited.permissions].filter((p) => p !== "tickets.read")) };
  expect(await openBySite(blind)).toBeNull();
});
