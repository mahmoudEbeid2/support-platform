import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import type { CurrentUser } from "@/core/permissions/can";
import { siteAccess, siteOnboarding, sites } from "@/core/sites/schema";
import { openItem } from "@/modules/vault/items";
import { accessOf } from "@/modules/vault/items";
import { decodeText, openFile } from "@/modules/vault/import/file";
import { fromSheet, isMapped, mapHeader, MAX_BYTES, readRows, readText, type FoundMailbox, type Read } from "@/modules/vault/import/read";
import { isGoing, merge, rowProblem, rowState, settings, toRows } from "@/modules/vault/import/rows";
import { importMailboxes, matchSite, planImport, testRow, type ImportRow } from "@/modules/vault/import/service";
import { addMailboxes, listMailboxes } from "@/modules/vault/mailboxes";
import { siteMailboxes, vaultEvents } from "@/modules/vault/schema";
import { addSite, setupWorkspace } from "./helpers";

const boxes = (read: Read | null): FoundMailbox[] => {
  if (!read || !("mailboxes" in read)) throw new Error(`No mailboxes: ${JSON.stringify(read)}`);
  return read.mailboxes;
};
const short = (read: Read | null) => boxes(read).map((b) => [b.address, b.password, b.incomingHost, b.outgoingHost]);
const buffer = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const text = (t: string) => buffer(new TextEncoder().encode(t));

describe("blocks", () => {
  const twice = (n: number) => `Username: u${n}@example.com\nPassword: fake-${n}\nIncoming Server: mail.example.com\nUsername: u${n}@example.com\nPassword: fake-${n}\nOutgoing Server: smtp.example.com\n`;
  const once = (n: number) => `Username: u${n}@example.com\nPassword: fake-${n}\nIncoming Server: mail.example.com\nOutgoing Server: smtp.example.com\n`;
  const want = [1, 2, 3].map((n) => [`u${n}@example.com`, `fake-${n}`, "mail.example.com", "smtp.example.com"]);
  it("many of them, with or without the lines that repeat, and with or without empty lines", () => {
    for (const block of [twice, once]) for (const gap of ["", "\n", "\n---\n\n"]) expect(short(readText([1, 2, 3].map(block).join(gap)))).toEqual(want);
    expect(short(readText(twice(1) + once(2) + twice(3)))).toEqual(want);
    expect(short(readText(twice(1).replaceAll("\n", "\r\n")))).toEqual([want[0]]);
  });
  it("without an outgoing server, and with another name to log in", () => {
    expect(short(readText("Username: a@example.com\nPassword: fake-1\nIncoming Server: mail.example.com\nUsername: b@example.com\nPassword: fake-2"))).toEqual([["a@example.com", "fake-1", "mail.example.com", ""], ["b@example.com", "fake-2", "", ""]]);
    expect(boxes(readText("Email: a@example.com\nUsername: a_ex\nPassword: fake-1\nIncoming Server: mail.example.com\nUsername: a_ex\nPassword: fake-1\nOutgoing Server: mail.example.com\nEmail: b@example.com\nPassword: fake-2"))).toMatchObject([{ address: "a@example.com", username: "a_ex", outgoingHost: "mail.example.com" }, { address: "b@example.com" }]);
  });
  it("shows one with a wrong address, so it can be corrected", () => {
    expect(short(readText("Username: info\nPassword: fake-1\nUsername: b@example.com\nPassword: fake-2"))).toEqual([["info", "fake-1", "", ""], ["b@example.com", "fake-2", "", ""]]);
  });
});

describe("one on each line", () => {
  it.each([
    ["a@example.com fake pass", "fake pass"], ["a@example.com:fa:ke", "fa:ke"], ["a@example.com,fa,ke", "fa,ke"], ["a@example.com;fake", "fake"], ["a@example.com | fake", "fake"],
    ["a@example.com\tfake", "fake"], ["1. a@example.com - fake", "fake"], ['"a@example.com","fa,""ke"', 'fa,"ke'], ["a@example.com my.secret", "my.secret"], ["A@Example.com mail", "mail"],
  ])("%s", (line, password) => expect(short(readText(line))).toEqual([["a@example.com", password, "", ""]]));
  it("with one server or two", () => {
    expect(short(readText("a@example.com mail mail.example.com"))).toEqual([["a@example.com", "mail", "mail.example.com", "mail.example.com"]]);
    expect(boxes(readText("a@example.com | fa|ke | imap.host.com:143 | smtp.host.com:587"))).toMatchObject([{ password: "fa|ke", incomingHost: "imap.host.com", incomingPort: 143, outgoingHost: "smtp.host.com", outgoingPort: 587 }]);
    expect(short(readText("a@example.com:fake:mail.example.com"))).toEqual([["a@example.com", "fake", "mail.example.com", "mail.example.com"]]);
  });
  it("many, with lines that say nothing, and one without a password", () => {
    expect(short(readText("Our mailboxes\n\na@example.com fake-1\nb@example.com fake-2\nc@example.com\n"))).toEqual([["a@example.com", "fake-1", "", ""], ["b@example.com", "fake-2", "", ""], ["c@example.com", "", "", ""]]);
    expect(readText("hello\nworld")).toBeNull();
    expect(readText("")).toBeNull();
  });
  it("more columns than we know are asked about", () => {
    const read = readText("a@example.com,fake-1,John\nb@example.com,fake-2,Mary");
    expect(read).toMatchObject({ sheet: { header: false, mapping: ["address", null, null] } });
  });
});

describe("tables", () => {
  it("finds the columns by their names", () => {
    expect(mapHeader(["E-mail", "Pass", "IMAP host", "SMTP Port", "Domain", "Phone"])).toEqual(["address", "password", "incomingHost", "outgoingPort", "site", null]);
    expect(mapHeader(["E-Posta Adresi", "ŞİFRE", "KULLANICI ADI", "Giden Sunucu"])).toEqual(["address", "password", "username", "outgoingHost"]);
    expect(mapHeader(["الإيميل", "الباسورد", "الموقع", "ملاحظات"])).toEqual(["address", "password", "site", "notes"]);
    expect(isMapped(mapHeader(["Name", "Phone"]))).toBe(false);
  });
  it.each([[","], [";"], ["\t"], ["|"]])("with %j between the columns", (sep) => {
    const table = [["Email", "Password", "IMAP", "IMAP port", "SMTP", "Webmail", "Notes", "Site"], ["A@example.com", "fake-1", "mail.example.com", "143", "smtp.example.com:587", "example.com/webmail", "boss", "example.com"], ["b@example.com", "fake-2", "", "", "", "", "", ""]].map((r) => r.join(sep)).join("\r\n");
    expect(boxes(readText(table))).toMatchObject([
      { address: "a@example.com", password: "fake-1", incomingHost: "mail.example.com", incomingPort: 143, outgoingHost: "smtp.example.com", outgoingPort: 587, webmail: "example.com/webmail", notes: "boss", site: "example.com" },
      { address: "b@example.com", password: "fake-2", incomingHost: "" },
    ]);
  });
  it("email:password as the first line, and quotes", () => {
    expect(short(readText("email:password\na@example.com:fake-1"))).toEqual([["a@example.com", "fake-1", "", ""]]);
    expect(short(readText('"Email","Password"\n"a@example.com","fa,""ke"'))).toEqual([["a@example.com", 'fa,"ke', "", ""]]);
  });
  it("asks when the names say nothing, and then takes the answer", () => {
    const read = readRows([["Kişi", "Bilgi 1", "Bilgi 2"], ["Ali", "a@example.com", "fake-1"], ["Ece", "e@example.com", "fake-2"]]);
    if (!read || !("sheet" in read)) throw new Error("No sheet");
    expect(read.sheet).toMatchObject({ header: true, mapping: [null, "address", null] });
    expect(fromSheet({ ...read.sheet, mapping: [null, "address", "password"] }).map((b) => [b.address, b.password])).toEqual([["a@example.com", "fake-1"], ["e@example.com", "fake-2"]]);
  });
});

describe("files", () => {
  const book = (type: "xlsx" | "biff8", sheets: Record<string, unknown[][]>) => {
    const wb = XLSX.utils.book_new();
    for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
    return buffer(new Uint8Array(XLSX.write(wb, { type: "array", bookType: type }) as ArrayBuffer));
  };
  it.each([["xlsx", "list.xlsx"], ["biff8", "list.xls"]] as const)("reads %s, and all of its sheets", async (type, name) => {
    const opened = await openFile(name, book(type, { Mail: [["Email", "Şifre", "Port"], ["a@example.com", 123456789012, 993], ["b@example.com", "007", ""]], Empty: [], Other: [["x"]] }));
    if (!("sheets" in opened)) throw new Error("No sheets");
    expect(opened.sheets.map((s) => s.name)).toEqual(["Mail", "Other"]);
    // A long number stays as it was typed.
    expect(short(readRows(opened.sheets[0]!.rows))).toEqual([["a@example.com", "123456789012", "", ""], ["b@example.com", "007", "", ""]]);
  });
  it("reads Word, with a table too", async () => {
    const zip = XLSX.CFB.utils.cfb_new();
    const xml = "<w:document><w:body><w:p><w:r><w:t>Username: a@example.com</w:t></w:r></w:p><w:p><w:r><w:t>Password: fa&amp;ke</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:t>Username: b@example.com</w:t></w:p></w:tc><w:tc><w:p><w:t>Password: fake-2</w:t></w:p></w:tc></w:tr></w:tbl></w:body></w:document>";
    XLSX.CFB.utils.cfb_add(zip, "/word/document.xml", new TextEncoder().encode(xml));
    const opened = await openFile("a.docx", buffer(new Uint8Array(XLSX.CFB.write(zip, { type: "array", fileType: "zip" }) as unknown as number[])));
    expect(short(readText((opened as { text: string }).text))).toEqual([["a@example.com", "fa&ke", "", ""], ["b@example.com", "fake-2", "", ""]]);
  });
  it("reads text of an old Excel, and refuses what is too large or something else", async () => {
    expect(decodeText(new Uint8Array([0xde, 0x69, 0x66, 0x72, 0x65]))).toBe("Şifre");
    expect(await openFile("a.csv", text("\uFEFFemail,password\na@example.com,fake-1"))).toMatchObject({ text: expect.stringContaining("fake-1") });
    await expect(openFile("a.csv", new ArrayBuffer(MAX_BYTES + 1))).rejects.toThrow("2 MB");
    await expect(openFile("a.pdf", text("x"))).rejects.toThrow("copy the text");
    await expect(openFile("a.exe", text("x"))).rejects.toThrow("Choose a");
    const damaged = await openFile("a.docx", text("PK fake-secret")).catch((e: Error) => e);
    expect(String(damaged)).toContain("UserError");
    expect(String(damaged)).not.toContain("fake-secret");
  });
});

it("finds the site of an address", () => {
  const list = [{ id: "main", domain: "example.com", registrableDomain: "example.com" }, { id: "shop", domain: "shop.example.com", registrableDomain: "example.com" }, { id: "blog", domain: "blog.other.co.uk", registrableDomain: "other.co.uk" }];
  expect(["example.com", "mail.example.com", "shop.example.com", "eu.shop.example.com", "other.co.uk", "vordal.bg", "co.uk", "notexample.com"].map((d) => matchSite(d, list))).toEqual(["main", "main", "shop", "shop", "blog", null, null, null]);
});

describe("the review and the import", () => {
  let ws: Awaited<ReturnType<typeof setupWorkspace>>;
  let owner: CurrentUser;
  let site: Awaited<ReturnType<typeof addSite>>;
  const yes = { confirmed: true };
  const [ONE, TWO] = ["fake-import-1", "fake-import-2"];
  const spies = (["log", "info", "warn", "error"] as const).map((k) => vi.spyOn(console, k));
  const plan = (found: FoundMailbox[]) => planImport(owner, found.map((f) => f.address));
  const go = async (list: string, change: (r: ReturnType<typeof toRows>[number]) => void = () => undefined, by = owner) => {
    const found = merge(boxes(readText(list)));
    const p = await planImport(by, found.map((f) => f.address));
    const rows = toRows(found, p);
    rows.forEach(change);
    const input = rows.filter((r) => isGoing(r, p, rows)).map((r): ImportRow => ({ target: p.existing[r.address] ? { siteId: p.existing[r.address]!.siteId } : r.target!, update: !!p.existing[r.address], box: settings(r, p).box }));
    return importMailboxes(by, input);
  };
  beforeEach(async () => {
    ws = await setupWorkspace();
    owner = ws.owner.ctx;
    site = await addSite(owner, "example.com");
  });
  afterEach(() => spies.forEach((s) => s.mockClear()));

  it("guesses the servers from the domain, and says so", async () => {
    const found = boxes(readText("a@example.com fake-1\nb@example.com:fake-2"));
    const p = await plan(found);
    const [row] = toRows(found, p);
    expect(settings(row!, p)).toMatchObject({ guessed: { incoming: true, outgoing: true }, box: { incomingHost: "mail.example.com", incomingPort: 993, incomingSecurity: "ssl", outgoingHost: "mail.example.com", outgoingPort: 465, outgoingSecurity: "ssl" } });
    // The company of its email is known: then those are the servers.
    expect(settings(row!, p, "Google Workspace")).toMatchObject({ guessed: { incoming: true }, box: { incomingHost: "imap.gmail.com", provider: "Google Workspace" } });
    expect(settings({ ...row!, incomingHost: "in.example.com", outgoingHost: "out.example.com", outgoingPort: 587, webmail: "example.com/webmail" }, p)).toMatchObject({ guessed: { incoming: false, outgoing: false }, box: { outgoingSecurity: "starttls", webmailUrl: "https://example.com/webmail" } });
  });

  it("marks what is new, what exists, what has no site and what is wrong", async () => {
    await addMailboxes(owner, site.id, [{ address: "old@example.com", password: ONE, webmailUrl: null }]);
    const found = merge(boxes(readText(`old@example.com ${TWO}\nnew@example.com ${ONE}\nnew@example.com ${ONE}\nx@vordal.bg ${ONE}\ny@gmail.com ${ONE}\nempty@example.com\nnew@example.com ${TWO}`)));
    const p = await plan(found);
    const rows = toRows(found, p);
    expect(rows.map((r) => [r.address, rowState(r, p, rows), r.on])).toEqual([["old@example.com", "exists", false], ["new@example.com", "new", true], ["x@vordal.bg", "site", true], ["y@gmail.com", "site", true], ["empty@example.com", "invalid", true], ["new@example.com", "invalid", true]]);
    expect(p.domains["vordal.bg"]).toEqual({ siteId: null, create: "vordal.bg" });
    // Nobody makes a site for gmail.com.
    expect(p.domains["gmail.com"]).toEqual({ siteId: null, create: null });
    expect(rowProblem({ ...rows[1]!, address: "new@example" })).toBe("Not an email address");
    expect(rows.filter((r) => isGoing(r, p, rows)).map((r) => r.address)).toEqual(["new@example.com"]);
    // From the page of a site, all of them start there.
    expect(toRows(found, p, site.id)[2]!.target).toEqual({ siteId: site.id });
    expect(JSON.stringify(p)).not.toContain("fake-import");
  });

  it("saves encrypted, for the people of the site, in one line of the activity and without a password anywhere", async () => {
    const [mine, other, admin] = [await ws.add("developer"), await ws.add("developer"), await ws.add("admin")];
    const second = await addSite(owner, "second.com");
    await db.insert(siteAccess).values({ workspaceId: ws.workspace.id, siteId: site.id, userId: mine.user.id });
    const done = await go(`a@example.com ${ONE}\nb@mail.example.com ${TWO}\nc@second.com ${ONE}`, undefined, admin.ctx);
    expect(done).toMatchObject({ created: 3, updated: 0, notSaved: 0, sites: [{ id: site.id, created: 2, isNew: false }, { id: second.id, created: 1 }] });
    const all = await listMailboxes(owner);
    const a = all.find((b) => b.address === "a@example.com")!;
    expect(await openItem(owner, { type: "mailbox", id: a.id }, "secret", yes)).toBe(ONE);
    const given = (await accessOf(owner, "mailbox", [a.id]))[a.id]!.map((g) => g.userId);
    expect(new Set(given)).toEqual(new Set([mine.user.id, admin.user.id]));
    expect(given).not.toContain(other.user.id);
    const log = await db.select().from(activityLog).where(and(eq(activityLog.workspaceId, ws.workspace.id), eq(activityLog.action, "mailbox.import"))).orderBy(activityLog.createdAt);
    expect(log).toMatchObject([{ targetName: "3 mailboxes (2 sites)" }]);
    expect(await db.$count(vaultEvents, and(eq(vaultEvents.workspaceId, ws.workspace.id), eq(vaultEvents.action, "create")))).toBe(3);
    const kept = JSON.stringify([all, await db.select().from(siteMailboxes).where(eq(siteMailboxes.workspaceId, ws.workspace.id)), await db.select().from(activityLog).where(eq(activityLog.workspaceId, ws.workspace.id)).orderBy(activityLog.createdAt), done, spies.map((s) => s.mock.calls)]);
    for (const secret of [ONE, TWO]) expect(kept).not.toContain(secret);
  });

  it("creates the site when they choose it, with its data on the way, or leaves it out", async () => {
    const list = `a@vordal.bg ${ONE}\nb@mail.vordal.bg ${TWO}\nc@example.com ${ONE}`;
    expect(await go(list)).toMatchObject({ created: 1, sites: [{ id: site.id }] });
    const done = await go(list, (r) => { if (r.address.endsWith("vordal.bg")) r.target = { create: "vordal.bg" }; });
    expect(done).toMatchObject({ created: 2, sites: [{ name: "vordal.bg", isNew: true, created: 2 }] });
    const [added] = await db.select().from(sites).where(and(eq(sites.workspaceId, ws.workspace.id), eq(sites.domain, "vordal.bg")));
    expect(added!.id).toBe(done.sites[0]!.id);
    expect(await db.$count(siteOnboarding, eq(siteOnboarding.siteId, added!.id))).toBe(1);
  });

  it("changes the password of one that exists only when asked, and keeps the rest", async () => {
    const [id] = await addMailboxes(owner, site.id, [{ address: "a@example.com", password: ONE, webmailUrl: null, incomingHost: "own.example.com" }]);
    await expect(go(`a@example.com ${TWO}`)).rejects.toThrow("Nothing to import");
    expect(await go(`a@example.com ${TWO} mail.example.com`, (r) => (r.on = true))).toMatchObject({ created: 0, updated: 1 });
    expect(await openItem(owner, { type: "mailbox", id: id! }, "secret", yes)).toBe(TWO);
    expect(await listMailboxes(owner)).toMatchObject([{ incomingHost: "own.example.com" }]);
  });

  it("all of one site or nothing, and the other sites go on", async () => {
    const second = await addSite(owner, "second.com");
    const box = (address: string): ImportRow["box"] => ({ address, password: ONE, webmailUrl: null });
    await addMailboxes(owner, second.id, [box("taken@second.com")]);
    const done = await importMailboxes(owner, [
      { target: { siteId: second.id }, update: false, box: box("fine@second.com") }, { target: { siteId: second.id }, update: false, box: box("taken@second.com") },
      { target: { siteId: site.id }, update: false, box: box("a@example.com") },
    ]);
    expect(done).toMatchObject({ created: 1, notSaved: 2, sites: [{ created: 0, error: expect.stringContaining("taken@second.com is saved already") }, { created: 1 }] });
    expect((await listMailboxes(owner, { siteId: second.id })).map((b) => b.address)).toEqual(["taken@second.com"]);
  });

  it("only believes a test that the server did itself", async () => {
    const works = { incoming: { kind: "works" as const }, outgoing: { kind: "works" as const } };
    const input = { address: "a@example.com", password: ONE, webmailUrl: null, incomingHost: "mail.example.com", outgoingHost: "mail.example.com" };
    const tested = (await testRow(owner, input, async () => ({ result: works })))!;
    expect(tested.proof).not.toContain(ONE);
    const save = (address: string, proof: string, password = ONE) => importMailboxes(owner, [{ target: { siteId: site.id }, update: false, box: { ...input, address, password }, proof }]);
    await save("a@example.com", tested.proof);
    await save("b@example.com", tested.proof);
    await save("c@example.com", "made up");
    expect((await listMailboxes(owner)).map((b) => [b.address, b.loginStatus])).toEqual([["a@example.com", "works"], ["b@example.com", null], ["c@example.com", null]]);
  });

  it("only for people who manage the accounts, for sites of their own, and up to a limit", async () => {
    const row = (n = 0): ImportRow => ({ target: { siteId: site.id }, update: false, box: { address: `u${n}@example.com`, password: ONE, webmailUrl: null } });
    const dev = (await ws.add("developer")).ctx;
    await expect(planImport(dev, ["a@example.com"])).rejects.toThrow("permission");
    await expect(importMailboxes(dev, [row()])).rejects.toThrow("permission");
    await expect(testRow(dev, row().box)).rejects.toThrow("permission");
    const strange = (await setupWorkspace()).owner.ctx;
    expect(await planImport(strange, ["a@example.com"])).toMatchObject({ sites: [], existing: {}, domains: { "example.com": { siteId: null } } });
    expect(await importMailboxes(strange, [row()])).toMatchObject({ created: 0, sites: [{ error: "Site not found." }] });
    await expect(importMailboxes(owner, Array.from({ length: 1001 }, (_, n) => row(n)))).rejects.toThrow("at most 1000");
    await expect(importMailboxes(owner, [{ ...row(), box: { ...row().box, password: "" } }])).rejects.toThrow("no password");
  });
});
