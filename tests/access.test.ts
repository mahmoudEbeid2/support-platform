import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { listActivity } from "@/core/activity/service";
import { loadCurrentUser } from "@/core/auth/context";
import { signInWithMagicToken } from "@/core/auth/login";
import { listClients, saveClient } from "@/core/clients/service";
import { db } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import { can, canEverywhere } from "@/core/permissions/can";
import { deleteRole, saveRole } from "@/core/permissions/service";
import { setModuleEnabled } from "@/core/settings/service";
import { getSite, listSites, setSiteArchived, setUserSites, updateSite } from "@/core/sites/service";
import { workspaceMembers } from "@/core/users/schema";
import {
  acceptInvitation, inviteUser, listInvitations, listMembers, resendInvitation, setMemberStatus, updateMember,
} from "@/core/users/service";
import { addMember, addSite, lastToken, reload, sessionVersion, setupWorkspace, siteData, unique } from "./helpers";

let ws: Awaited<ReturnType<typeof setupWorkspace>>;
beforeAll(async () => {
  ws = await setupWorkspace();
});

describe("phase 1 goal: invite someone with a custom role, they see only what it allows", () => {
  it("works end to end, and a role change signs them out", async () => {
    const owner = ws.owner.ctx;
    const mine = await addSite(owner, `${unique("mine")}.com`, { notes: "internal note" });
    const other = await addSite(owner, `${unique("other")}.com`);
    const role = await saveRole(owner, null, {
      name: "Content editor",
      siteScope: "assigned",
      permissions: ["core.sites.read", "core.sites.write"],
    });

    const address = `${unique("editor")}@example.com`;
    await inviteUser(owner, { email: address.toUpperCase(), roleId: role.id, clientId: "" });
    const invite = lastToken();
    const magic = await acceptInvitation(invite, { name: "Editor" });
    const signedIn = await signInWithMagicToken(magic, "1.1.1.1");
    expect(signedIn?.email).toBe(address);
    await expect(acceptInvitation(invite, {})).rejects.toThrow(UserError);

    let editor = (await loadCurrentUser(signedIn!.id, signedIn!.sessionVersion))!;
    expect(await listSites(editor)).toEqual([]);

    await setUserSites(owner, editor.id, [mine.id]);
    editor = await reload(editor);
    expect((await listSites(editor)).map((s) => s.id)).toEqual([mine.id]);
    expect(await getSite(editor, mine.id)).toMatchObject({ internal: false, notes: "", access: [], links: [] });
    await expect(getSite(editor, other.id)).rejects.toThrow("Site not found");
    await expect(updateSite(editor, other.id, siteData(other.domain))).rejects.toThrow(ForbiddenError);
    await expect(setSiteArchived(editor, mine.id, true)).rejects.toThrow(ForbiddenError);
    await expect(addSite(editor, "new-site.com")).rejects.toThrow(ForbiddenError);
    await expect(listMembers(editor)).rejects.toThrow(ForbiddenError);
    await expect(listActivity(editor, {})).rejects.toThrow(ForbiddenError);
    await expect(listClients(editor)).rejects.toThrow(ForbiddenError);

    // Saving can't wipe or change what this role can't see.
    const client = await saveClient(owner, null, { name: unique("Client"), contactEmail: "", externalId: "" });
    await updateSite(editor, mine.id, siteData(mine.domain, { name: "Renamed", notes: "overwritten", clientId: client.id, access: [] }));
    const after = await getSite(owner, mine.id);
    expect(after).toMatchObject({ name: "Renamed", notes: "internal note", clientId: null });
    expect(after.access.map((a) => a.userId)).toEqual([editor.id]);

    const member = (await listMembers(owner)).find((m) => m.userId === editor.id)!;
    await updateMember(owner, member.id, { roleId: (await ws.role("client")).id, clientId: "" });
    expect(await loadCurrentUser(editor.id, signedIn!.sessionVersion)).toBeNull();
  });
});

describe("can()", () => {
  it("limits assigned roles to site-scoped permissions", async () => {
    const site = await addSite(ws.owner.ctx, `${unique("scope")}.com`);
    const client = (await ws.add("client")).ctx;
    expect(can(client, "core.sites.read")).toBe(true);
    expect(can(client, "core.sites.read", { siteId: site.id })).toBe(false);
    expect(canEverywhere(client, "core.sites.read")).toBe(false);
    const forged = { ...client, permissions: new Set(["core.users.manage"]) };
    expect(can(forged, "core.users.manage")).toBe(false);
    expect(() => can(client, "core.nope")).toThrow();
  });

  it("gives a client user the sites of their company", async () => {
    const owner = ws.owner.ctx;
    const company = await saveClient(owner, null, { name: unique("Vet"), contactEmail: "", externalId: "" });
    const site = await addSite(owner, `${unique("vet")}.com.tr`, { clientId: company.id });
    const contact = (await ws.add("client", { clientId: company.id })).ctx;
    expect((await listSites(contact)).map((s) => s.id)).toEqual([site.id]);
    await setSiteArchived(owner, site.id, true);
    expect(await listSites(await reload(contact), { status: "archived" })).toEqual([]);
  });

  it("denies everything in a disabled module, even to the Owner", async () => {
    expect(can(ws.owner.ctx, "monitoring.read")).toBe(true);
    await setModuleEnabled(ws.owner.ctx, "monitoring", false);
    expect(can(await reload(ws.owner.ctx), "monitoring.read")).toBe(false);
    await setModuleEnabled(ws.owner.ctx, "monitoring", true);
  });

  it("keeps workspaces apart", async () => {
    const owner = ws.owner.ctx;
    const other = await setupWorkspace();
    const site = await addSite(other.owner.ctx, `${unique("tenant")}.com`);
    const roleId = (await ws.role("client")).id;
    await expect(getSite(owner, site.id)).rejects.toThrow("Site not found");
    await expect(updateMember(owner, other.owner.member.id, { roleId, clientId: "" })).rejects.toThrow("User not found");
    await expect(
      inviteUser(owner, { email: "x@example.com", roleId: (await other.role("client")).id, clientId: "" }),
    ).rejects.toThrow("Role not found");
    await expect(addSite(owner, `${unique("x")}.com`, { access: [{ userId: other.owner.user.id }] })).rejects.toThrow("not a member");
  });
});

describe("privilege escalation", () => {
  it("stops an Admin from touching Owners or handing out more than they have", async () => {
    const admin = (await ws.add("admin")).ctx;
    const ownerRole = await ws.role("owner");
    await expect(inviteUser(admin, { email: "a@example.com", roleId: ownerRole.id, clientId: "" })).rejects.toThrow("Only an Owner");
    await expect(setMemberStatus(admin, ws.owner.member.id, "disabled")).rejects.toThrow("Only an Owner");
    await expect(saveRole(admin, ownerRole.id, { name: "Owner", siteScope: "all", permissions: [] })).rejects.toThrow();

    const hr = await saveRole(ws.owner.ctx, null, {
      name: unique("HR"),
      siteScope: "all",
      permissions: ["core.users.manage", "core.roles.manage"],
    });
    const limited = (await addMember(ws.workspace.id, hr.id)).ctx;
    await expect(
      saveRole(limited, hr.id, { name: "HR", siteScope: "all", permissions: ["core.users.manage", "core.settings.manage"] }),
    ).rejects.toThrow("permissions you don't have");
    await expect(
      inviteUser(limited, { email: "b@example.com", roleId: (await ws.role("admin")).id, clientId: "" }),
    ).rejects.toThrow("permissions you don't have");
  });

  it("rejects workspace-wide permissions on an assigned role", async () => {
    await expect(
      saveRole(ws.owner.ctx, null, { name: unique("Bad"), siteScope: "assigned", permissions: ["core.users.manage"] }),
    ).rejects.toThrow("workspace-wide");
  });

  it("protects system and used roles from deletion", async () => {
    await expect(deleteRole(ws.owner.ctx, (await ws.role("designer")).id)).rejects.toThrow("System roles");
    const role = await saveRole(ws.owner.ctx, null, { name: unique("Temp"), siteScope: "all", permissions: [] });
    await addMember(ws.workspace.id, role.id);
    await expect(deleteRole(ws.owner.ctx, role.id)).rejects.toThrow("used by members");
  });
});

describe("owners", () => {
  it("blocks changing your own role and disabling yourself", async () => {
    const roleId = (await ws.role("client")).id;
    await expect(updateMember(ws.owner.ctx, ws.owner.member.id, { roleId, clientId: "" })).rejects.toThrow("your own role");
    await expect(setMemberStatus(ws.owner.ctx, ws.owner.member.id, "disabled")).rejects.toThrow("disable yourself");
  });

  it("keeps one Owner when two demote each other at the same time", async () => {
    const w = await setupWorkspace();
    const second = await w.add("owner");
    const roleId = (await w.role("client")).id;
    const results = await Promise.allSettled([
      updateMember(w.owner.ctx, second.member.id, { roleId, clientId: "" }),
      updateMember(second.ctx, w.owner.member.id, { roleId, clientId: "" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const owners = await db
      .select()
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, w.workspace.id), eq(workspaceMembers.roleId, (await w.role("owner")).id)));
    expect(owners).toHaveLength(1);
  });
});

describe("disabling and invitations", () => {
  it("signs a disabled user out and keeps history", async () => {
    const dev = await ws.add("developer");
    const before = await sessionVersion(dev.user.id);
    await setMemberStatus(ws.owner.ctx, dev.member.id, "disabled");
    expect(await loadCurrentUser(dev.user.id, before)).toBeNull();
    expect(await loadCurrentUser(dev.user.id)).toBeNull();
    const log = await db.select().from(activityLog).where(eq(activityLog.targetId, dev.user.id)).orderBy(activityLog.createdAt);
    expect(log.map((l) => l.action)).toContain("user.disable");
  });

  it("kills the old link when an invitation is resent", async () => {
    const address = `${unique("resend")}@example.com`;
    await inviteUser(ws.owner.ctx, { email: address, roleId: (await ws.role("designer")).id, clientId: "" });
    const old = lastToken();
    const inv = (await listInvitations(ws.owner.ctx)).find((i) => i.email === address)!;
    await resendInvitation(ws.owner.ctx, inv.id);
    await expect(acceptInvitation(old, {})).rejects.toThrow("no longer valid");
    await acceptInvitation(lastToken(), {});
  });
});
