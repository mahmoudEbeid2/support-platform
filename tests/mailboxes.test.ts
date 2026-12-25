import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { mailHosts } from "@/core/providers/mail-hosts";
import { listTeams, saveTeam } from "@/core/teams/service";
import type { CurrentUser } from "@/core/permissions/can";
import { listVaultEvents, openedBy } from "@/modules/vault/audit";
import { accessOf, logItemCopy, openItem, setItemAccess } from "@/modules/vault/items";
import { addMailboxes, listMailboxes, saveMailbox, setMailboxArchived, type MailboxInput } from "@/modules/vault/mailboxes";
import { readMailboxes } from "@/modules/vault/paste";
import { siteMailboxes } from "@/modules/vault/schema";
import { searchVault } from "@/modules/vault/search";
import { addSite, setupWorkspace } from "./helpers";

const PASSWORD = "fake-mail-pass-1";

describe("reading a pasted text", () => {
  it("understands the format we use", () => {
    expect(readMailboxes(`Username: Info@Example.com\nPassword: ${PASSWORD}\nIncoming Server: mail.example.com\nOutgoing Server: smtp.example.com`)).toEqual([
      { address: "info@example.com", username: "Info@Example.com", password: PASSWORD, incomingType: "imap", incomingHost: "mail.example.com", incomingPort: null, outgoingHost: "smtp.example.com", outgoingPort: null },
    ]);
  });
  it("reads it from one line, and with ports", () => {
    const [box] = readMailboxes("Username: a@example.com Password: x:y;z,1 Incoming Server: mail.example.com IMAP Port: 993 POP3 Port: 995 Outgoing Server: mail.example.com SMTP Port: 587");
    expect(box).toMatchObject({ address: "a@example.com", password: "x:y;z,1", incomingType: "imap", incomingPort: 993, outgoingHost: "mail.example.com", outgoingPort: 587 });
    expect(readMailboxes("Email: a@example.com\nPOP3 Server: pop.example.com:995\nSMTP: smtp.example.com:465")[0]).toMatchObject({ incomingType: "pop3", incomingHost: "pop.example.com", incomingPort: 995, outgoingPort: 465 });
  });
  it("splits several blocks, with or without an empty line", () => {
    const block = (n: number, gap: string) => `Username: u${n}@example.com\nPassword: fake-${n}\nIncoming Server: mail.example.com\nOutgoing Server: mail.example.com\n${gap}`;
    for (const gap of ["", "\n", "\r\n-----\r\n"]) expect(readMailboxes([1, 2, 3].map((n) => block(n, gap)).join("")).map((b) => [b.address, b.password])).toEqual([["u1@example.com", "fake-1"], ["u2@example.com", "fake-2"], ["u3@example.com", "fake-3"]]);
    // An address and another name to log in with are one mailbox.
    expect(readMailboxes("Email: info@example.com\nUsername: info_ex\nPassword: fake-1\nEmail: two@example.com\nPassword: fake-2")).toMatchObject([{ address: "info@example.com", username: "info_ex" }, { address: "two@example.com", password: "fake-2" }]);
  });
  it("reads Turkish and Arabic, and leaves out what is not a password", () => {
    expect(readMailboxes("E-posta: bilgi@example.com\nŞifre: fake-1\nGelen sunucu: mail.example.com\nGiden sunucu: mail.example.com")).toMatchObject([{ address: "bilgi@example.com", password: "fake-1", incomingHost: "mail.example.com" }]);
    expect(readMailboxes("اسم المستخدم: a@example.com\nكلمة المرور: fake-1\nسيرفر الوارد: mail.example.com")).toMatchObject([{ address: "a@example.com", password: "fake-1", incomingHost: "mail.example.com" }]);
    expect(readMailboxes("Username: a@example.com\nPassword: Use the email account’s password.")).toMatchObject([{ password: "" }]);
    expect(readMailboxes("Password: fake-1")).toEqual([]);
    expect(readMailboxes("hello")).toEqual([]);
  });
});

it("knows the servers of the big ones", () => {
  expect(mailHosts("Google Workspace", "example.com")).toMatchObject({ incomingHost: "imap.gmail.com", outgoingPort: 465 });
  expect(mailHosts("Microsoft 365", "example.com")).toMatchObject({ outgoingPort: 587, outgoingSecurity: "starttls" });
  expect(mailHosts("Natro", "example.com")).toMatchObject({ incomingHost: "mail.example.com", outgoingHost: "mail.example.com", webmailUrl: "" });
});

describe("mailboxes of a site", () => {
  let ws: Awaited<ReturnType<typeof setupWorkspace>>;
  let owner: CurrentUser;
  let site: Awaited<ReturnType<typeof addSite>>;
  const code = (u: CurrentUser): CurrentUser => ({ ...u, twoFactor: { on: true, required: true } });
  const box = (address: string, extra: Partial<MailboxInput> = {}): MailboxInput => ({ address, password: PASSWORD, notes: "fake note", webmailUrl: null, ...extra });
  const yes = { confirmed: true };
  beforeEach(async () => {
    ws = await setupWorkspace();
    owner = code(ws.owner.ctx);
    site = await addSite(owner, "mail.example.com");
  });

  it("are saved encrypted, and never listed with what is secret", async () => {
    const [id] = await addMailboxes(owner, site.id, [box("Info@Mail.Example.com")]);
    const [row] = await db.select().from(siteMailboxes).where(eq(siteMailboxes.id, id!));
    expect(row).toMatchObject({ address: "info@mail.example.com", username: "info@mail.example.com", incomingPort: 993, siteId: site.id });
    const everything = JSON.stringify([row, await listMailboxes(owner), await searchVault(owner), await listVaultEvents(owner, {}), await db.select().from(activityLog).where(eq(activityLog.workspaceId, ws.workspace.id))]);
    expect(everything).not.toContain(PASSWORD);
    expect(everything).not.toContain("fake note");
    expect(await openItem(owner, { type: "mailbox", id: id! }, "secret", yes)).toBe(PASSWORD);
    expect(await openItem(owner, { type: "mailbox", id: id! }, "notes", yes)).toBe("fake note");
    // An account with this id is something else.
    await expect(openItem(owner, { type: "account", id: id! }, "secret", yes)).rejects.toThrow("not found");
    await saveMailbox(owner, id!, { ...box("info@mail.example.com"), password: undefined, notes: "", provider: "natro" });
    expect((await listMailboxes(owner, { siteId: site.id }))[0]).toMatchObject({ hasPassword: true, hasNotes: false, provider: "Natro" });
    expect(await openedBy(owner, owner.id)).toMatchObject([{ id, type: "mailbox", siteId: site.id, sameSince: true }]);
  });

  it("belong to one site only, and are added all together or not at all", async () => {
    const other = await addSite(owner, "other.example.com");
    const [id] = await addMailboxes(owner, site.id, [box("a@example.com")]);
    await expect(addMailboxes(owner, other.id, [box("b@example.com"), box("A@example.com")])).rejects.toThrow("a@example.com is saved already, for mail.example.com");
    expect(await listMailboxes(owner, { siteId: other.id })).toEqual([]);
    await setMailboxArchived(owner, id!, true);
    expect(await listMailboxes(owner)).toEqual([]);
    await addMailboxes(owner, other.id, [box("a@example.com")]);
    await expect(setMailboxArchived(owner, id!, false)).rejects.toThrow("saved already");
  });

  it("are opened only by the people they were given to", async () => {
    const [id] = await addMailboxes(owner, site.id, [box("a@example.com")]);
    const item = { type: "mailbox" as const, id: id! };
    const dev = code((await ws.add("developer")).ctx);
    expect((await listMailboxes(dev))[0]).toMatchObject({ canReveal: false });
    await expect(openItem(dev, item, "secret", yes)).rejects.toThrow("weren't given this mailbox");
    await expect(logItemCopy(dev, item)).rejects.toThrow();
    await setItemAccess(owner, item, { userIds: [dev.id], teamIds: [] });
    expect((await listMailboxes(dev))[0]).toMatchObject({ canReveal: true });
    expect(await openItem(dev, item, "secret", yes)).toBe(PASSWORD);
    const input: Parameters<typeof saveTeam>[2] = { name: "Dev", icon: "users", color: "renewals", members: [owner.id], siteScope: "all", telegramChatId: "" };
    await saveTeam(owner, null, input);
    const team = (await listTeams(owner)).find((t) => t.name === input.name)!;
    await setItemAccess(owner, item, { userIds: [], teamIds: [team.id] });
    await expect(openItem(dev, item, "secret", yes)).rejects.toThrow("weren't given");
    expect((await accessOf(owner, "mailbox", [id!]))[id!]).toMatchObject([{ teamId: team.id, team: team.name }]);
    for (const p of [addMailboxes(dev, site.id, [box("x@example.com")]), saveMailbox(dev, id!, box("a@example.com")), setMailboxArchived(dev, id!, true), setItemAccess(dev, item, { userIds: [], teamIds: [] })]) await expect(p).rejects.toThrow();
    // Someone of another workspace doesn't even learn that it is there.
    const strange = code((await setupWorkspace()).owner.ctx);
    expect(await listMailboxes(strange)).toEqual([]);
    await expect(openItem(strange, item, "secret", yes)).rejects.toThrow("not found");
    await expect(addMailboxes(strange, site.id, [box("y@example.com")])).rejects.toThrow("Site not found");
  });

  it("an admin who adds one can open it", async () => {
    const admin = code((await ws.add("admin")).ctx);
    const [id] = await addMailboxes(admin, site.id, [box("a@example.com")]);
    expect(await openItem(admin, { type: "mailbox", id: id! }, "secret", yes)).toBe(PASSWORD);
    expect(await db.select().from(activityLog).where(and(eq(activityLog.workspaceId, ws.workspace.id), eq(activityLog.action, "mailbox.create")))).toMatchObject([{ actorUserId: admin.id, targetName: "a@example.com" }]);
  });
});
