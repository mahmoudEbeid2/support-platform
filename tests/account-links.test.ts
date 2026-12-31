import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { runHooks } from "@/core/modules/hooks";
import type { ProviderNames } from "@/core/providers/providers";
import { accountNames, listProviderNamesBySite, saveManualProvider } from "@/modules/monitoring/providers/service";
import { siteProviders } from "@/modules/monitoring/schema";
import { listVaultEvents, openedBy } from "@/modules/vault/audit";
import { logItemCopy } from "@/modules/vault/items";
import { candidates, foundOf, suggest, type FoundSite } from "@/modules/vault/match";
import { vaultAccess, vaultAccountSites, vaultLinkRefusals } from "@/modules/vault/schema";
import { confirmLinks, getAccount, linkSite, linkSites, listAccounts, noAccessBySite, saveAccount, setAccountArchived, unlinkSite, withoutAccount, type AccountInput } from "@/modules/vault/service";
import { addSite, setupWorkspace } from "./helpers";

let ws: Awaited<ReturnType<typeof setupWorkspace>>;
beforeEach(async () => void (ws = await setupWorkspace()));

const input = (provider: string, extra: Partial<AccountInput> = {}): AccountInput => ({ kind: "hosting", name: `${provider} account`, provider, loginUrl: null, username: "ops@example.com", password: "fake-password-123", ownerId: null, ...extra });
const names = (n: Partial<ProviderNames>): ProviderNames => ({ registrar: [], hosting: [], dns: [], email: [], ...n });
type Site = Awaited<ReturnType<typeof addSite>>;
const look = (site: Site, n: Partial<ProviderNames>) => db.transaction((tx) => runHooks(tx, site.workspaceId, "providersKnown", site, names(n)));
const links = (siteId: string) => db.select({ role: vaultAccountSites.role, accountId: vaultAccountSites.accountId, confirmed: vaultAccountSites.confirmed, by: vaultAccountSites.linkedBy, id: vaultAccountSites.id }).from(vaultAccountSites).where(eq(vaultAccountSites.siteId, siteId)).orderBy(vaultAccountSites.role);

describe("which account it could be", () => {
  const a = { id: "a", kind: "registrar", provider: "Natro" } as const;
  const b = { id: "b", kind: "hosting", provider: "natro" } as const;
  const c = { id: "c", kind: "hosting", provider: "Hetzner" } as const;
  it("goes by the company, and then by what the account is for", () => {
    expect(candidates("hosting", ["Natro"], [a, c])).toEqual([a]);
    expect(candidates("hosting", ["Natro"], [a, b, c])).toEqual([b]);
    expect(candidates("dns", ["NATRO"], [a, b, c])).toEqual([a, b]);
    // The reseller comes first, the registrar behind it second.
    expect(candidates("registrar", ["Natro", "Hetzner"], [c])).toEqual([c]);
    expect(candidates("hosting", [], [a])).toEqual([]);
    expect(candidates("hosting", [""], [{ ...a, provider: "" }])).toEqual([]);
  });
  it("suggests the sites of a new account", () => {
    const site = (id: string, found: FoundSite["found"]): FoundSite => ({ id, name: id, domain: `${id}.example.com`, found });
    const list = [site("one", { registrar: ["Natro"], dns: ["Natro"] }), site("two", { hosting: ["Hetzner"] }), site("three", { hosting: ["Natro"] })];
    expect(suggest(a, [], list).map((s) => [s.site.id, s.roles])).toEqual([["one", ["registrar", "dns"]], ["three", ["hosting"]]]);
    // The hosting belongs to the other account there.
    expect(suggest(a, [b], list).map((s) => [s.site.id, s.roles])).toEqual([["one", ["registrar", "dns"]]]);
    expect(suggest({ ...a, provider: " " }, [], list)).toEqual([]);
  });
});

describe("linking by itself", () => {
  it("links the only account that fits, and says so", async () => {
    const { ctx: owner } = ws.owner;
    const site = await addSite(owner, "one.example.com");
    const id = await saveAccount(owner, null, input("Natro"));
    await look(site, { registrar: ["PublicDomainRegistry", "Natro"], hosting: ["Hetzner"], email: ["Natro"] });
    expect(await links(site.id)).toMatchObject([{ role: "email_hosting", accountId: id, confirmed: false, by: null }, { role: "registrar", accountId: id, confirmed: false, by: null }]);
    const log = await db.select().from(activityLog).where(and(eq(activityLog.workspaceId, ws.workspace.id), eq(activityLog.action, "vault.auto_link"))).orderBy(activityLog.createdAt);
    expect(log).toHaveLength(2);
    expect(log[0]).toMatchObject({ actorLabel: "System", actorUserId: null, targetId: id });
    // Again changes nothing.
    const before = await links(site.id);
    await look(site, { registrar: ["Natro"], email: ["Natro"] });
    expect(await links(site.id)).toEqual(before);
    await confirmLinks(owner, before.map((l) => l.id));
    expect((await links(site.id)).every((l) => l.confirmed)).toBe(true);
  });

  it("leaves it to people when several fit, or none", async () => {
    const { ctx: owner } = ws.owner;
    const site = await addSite(owner, "two.example.com");
    await saveAccount(owner, null, input("Natro", { name: "A" }));
    await saveAccount(owner, null, input("Natro", { name: "B" }));
    await look(site, { hosting: ["Natro"], registrar: ["GoDaddy"] });
    expect(await links(site.id)).toEqual([]);
  });

  it("follows a site that moved, but never touches what someone confirmed", async () => {
    const { ctx: owner } = ws.owner;
    const site = await addSite(owner, "moved.example.com");
    const [natro, hetzner] = [await saveAccount(owner, null, input("Natro")), await saveAccount(owner, null, input("Hetzner"))];
    await look(site, { hosting: ["Natro"] });
    await look(site, { hosting: [] });
    expect(await links(site.id)).toMatchObject([{ accountId: natro }]);
    await look(site, { hosting: ["Hetzner"] });
    expect(await links(site.id)).toMatchObject([{ accountId: hetzner, confirmed: false }]);
    await look(site, { hosting: ["Contabo"] });
    expect(await links(site.id)).toEqual([]);
    await linkSite(owner, natro, site.id, "hosting");
    await look(site, { hosting: ["Hetzner"] });
    expect(await links(site.id)).toMatchObject([{ accountId: natro, confirmed: true, by: owner.id }]);
  });

  it("doesn't bring back what someone took away", async () => {
    const { ctx: owner } = ws.owner;
    const site = await addSite(owner, "no.example.com");
    const [first, other] = [await saveAccount(owner, null, input("Natro")), await saveAccount(owner, null, input("Hetzner"))];
    await look(site, { hosting: ["Natro"] });
    await unlinkSite(owner, (await links(site.id))[0]!.id);
    await look(site, { hosting: ["Natro"] });
    expect(await links(site.id)).toEqual([]);
    // Choosing it by hand counts again, and choosing another one refuses it again.
    await linkSite(owner, first, site.id, "hosting");
    expect(await db.$count(vaultLinkRefusals, eq(vaultLinkRefusals.siteId, site.id))).toBe(0);
    await linkSite(owner, other, site.id, "hosting");
    expect(await db.select().from(vaultLinkRefusals).where(eq(vaultLinkRefusals.siteId, site.id))).toMatchObject([{ accountId: first, role: "hosting" }]);
  });

  it("works from a name someone typed, and only with accounts of this workspace", async () => {
    const { ctx: owner } = ws.owner;
    const strange = await setupWorkspace();
    await saveAccount(strange.owner.ctx, null, input("Contabo"));
    const site = await addSite(owner, "typed.example.com");
    await saveManualProvider(owner, site.id, "hosting", { name: "contabo" });
    expect(await links(site.id)).toEqual([]);
    const id = await saveAccount(owner, null, input("Contabo"));
    await saveManualProvider(owner, site.id, "hosting", { name: "contabo" });
    expect(await links(site.id)).toMatchObject([{ accountId: id, role: "hosting" }]);
  });
});

describe("what counts as a company", () => {
  const site = { registrableDomain: "x.example", url: "https://x.example/" };
  const row = (extra: object) => ({ domain: "x.example", host: "x.example", ...extra }) as typeof siteProviders.$inferSelect;
  it("leaves out what nobody has an account for", () => {
    expect(accountNames(row({ registrar: "PublicDomainRegistry", reseller: "Natro", hostingOrg: "Cloudflare", behindProxy: true, dnsProvider: "Cloudflare", emailProvider: "None" }), site)).toEqual({ registrar: ["Natro", "PublicDomainRegistry"], hosting: [], dns: ["Cloudflare"], email: [] });
    expect(accountNames(row({ registrar: "Tucows", reseller: "Natro", registrarManual: "GoDaddy", hostingOrg: "Cloudflare", hostingManual: "Hetzner", behindProxy: true, dnsProvider: "Own nameservers", emailProvider: "Own mail server" }), site)).toEqual({ registrar: ["GoDaddy"], hosting: ["Hetzner"], dns: [], email: [] });
    expect(accountNames(null, site)).toEqual({ registrar: [], hosting: [], dns: [], email: [] });
  });
});

describe("accounts and their sites", () => {
  it("links the chosen sites with a new account, and remembers the others", async () => {
    const { ctx: owner } = ws.owner;
    const [a, b] = [await addSite(owner, "a.example.com"), await addSite(owner, "b.example.com")];
    for (const s of [a, b]) await saveManualProvider(owner, s.id, "hosting", { name: "Hetzner" });
    const sites = (await listProviderNamesBySite(owner)).map(({ names: n, ...s }) => ({ ...s, found: foundOf(n) }));
    expect((await withoutAccount(owner, sites)).map((s) => [s.domain, s.found])).toEqual([["a.example.com", { hosting: ["Hetzner"] }], ["b.example.com", { hosting: ["Hetzner"] }]]);
    const id = await saveAccount(owner, null, input("hetzner"), { link: [{ siteId: a.id, role: "hosting" }], refuse: [{ siteId: b.id, role: "hosting" }] });
    expect(await getAccount(owner, id)).toMatchObject({ provider: "Hetzner", sites: [{ domain: "a.example.com", confirmed: true, auto: false }] });
    await saveManualProvider(owner, b.id, "hosting", { name: "Hetzner" });
    expect(await links(b.id)).toEqual([]);
    expect(await withoutAccount(owner, sites, id)).toEqual([]);
    expect(await withoutAccount(owner, sites)).toHaveLength(1);
    // From the page of the account, a site that has another one keeps it.
    const other = await saveAccount(owner, null, input("Contabo"));
    expect(await linkSites(owner, other, [{ siteId: a.id, role: "hosting" }, { siteId: b.id, role: "hosting" }])).toBe(1);
    expect(await links(a.id)).toMatchObject([{ accountId: id }]);
    // An archived account doesn't hold its place.
    await setAccountArchived(owner, id, true);
    expect(await withoutAccount(owner, sites)).toMatchObject([{ id: a.id }]);
    expect(await linkSites(owner, other, [{ siteId: a.id, role: "hosting" }])).toBe(1);
    expect(await getAccount(owner, id)).toMatchObject({ sites: [] });
  });

  it("never links a site of another workspace, and needs the permission", async () => {
    const strange = await setupWorkspace();
    const theirs = await addSite(strange.owner.ctx, "theirs.example.com");
    const id = await saveAccount(ws.owner.ctx, null, input("Natro"));
    expect(await linkSites(ws.owner.ctx, id, [{ siteId: theirs.id, role: "hosting" }])).toBe(0);
    await linkSite(strange.owner.ctx, await saveAccount(strange.owner.ctx, null, input("Natro")), theirs.id, "hosting");
    await confirmLinks(ws.owner.ctx, (await links(theirs.id)).map((l) => l.id));
    await unlinkSite(ws.owner.ctx, (await links(theirs.id))[0]!.id);
    expect(await links(theirs.id)).toHaveLength(1);
    const { ctx: dev } = await ws.add("developer");
    for (const p of [linkSites(dev, id, []), confirmLinks(dev, [id]), listVaultEvents(dev, {}), openedBy(dev, dev.id)]) await expect(p).rejects.toThrow();
  });

  it("gives a new account to whoever wrote it down, and says where we can't get in", async () => {
    const { ctx: admin } = await ws.add("admin");
    const site = await addSite(ws.owner.ctx, "locked.example.com");
    const id = await saveAccount(admin, null, input("Natro", { accessStatus: "no_access", accessNote: "The old agency" }), { link: [{ siteId: site.id, role: "email_hosting" }], refuse: [] });
    expect(await db.select().from(vaultAccess).where(eq(vaultAccess.accountId, id))).toMatchObject([{ userId: admin.id }]);
    expect((await listAccounts(admin))[0]).toMatchObject({ canReveal: true });
    expect(await noAccessBySite(admin)).toEqual({ [site.id]: ["email_hosting"] });
  });

  it("tells what someone opened, and if it still works", async () => {
    const { ctx: owner } = ws.owner;
    const id = await saveAccount(owner, null, input("Natro"));
    await new Promise((r) => setTimeout(r, 5));
    await logItemCopy(owner, { type: "account", id });
    expect(await openedBy(owner, owner.id)).toMatchObject([{ id, name: "Natro account", sameSince: true }]);
    await new Promise((r) => setTimeout(r, 5));
    await saveAccount(owner, id, input("Natro", { name: "Renamed", password: "fake-password-456" }));
    expect(await openedBy(owner, owner.id)).toMatchObject([{ id, sameSince: false }]);
  });
});
