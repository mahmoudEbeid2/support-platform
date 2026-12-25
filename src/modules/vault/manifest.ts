import type { ModuleManifest } from "@/core/modules/types";
import { REVEALS_PER_HOUR } from "./constants";

export const vaultManifest: ModuleManifest = {
  key: "vault",
  name: "Accounts",
  permissions: [
    { key: "vault.read", label: "View accounts: names, providers and their sites", siteScoped: true },
    { key: "vault.reveal", label: "See passwords, of the accounts they were given", siteScoped: true, needsTwoFactor: true },
    { key: "vault.totp", label: "See 2FA codes, of the accounts they were given", siteScoped: true, needsTwoFactor: true, perPerson: true },
    { key: "vault.share", label: "Share a password with a link that works once", siteScoped: true },
    { key: "vault.manage", label: "Add and change accounts, and who can see them", siteScoped: false },
  ],
  defaultGrants: {
    admin: ["vault.read", "vault.reveal", "vault.totp", "vault.share", "vault.manage"],
    developer: ["vault.read", "vault.reveal"],
    designer: ["vault.read"],
  },
  nav: [
    { label: "Accounts", href: "/accounts", icon: "key", permission: "vault.read", order: 25, keywords: "vault passwords logins hosting registrar" },
    { label: "Add account", href: "/accounts?add=1", icon: "plus", permission: "vault.manage", order: 65, searchOnly: true, keywords: "new password login" },
    { label: "Who opened passwords", href: "/accounts/log", icon: "list", permission: "vault.manage", order: 66, searchOnly: true, keywords: "access log report vault" },
  ],
  siteTabs: [{ key: "accounts", label: "Accounts", permission: "vault.read", order: 25 }],
  kinds: { "vault.limit": { category: "vault", label: "Someone opened unusually many passwords" } },
  events: {
    "vault.limit": {
      severity: "critical", readPermission: "vault.manage", kind: "vault.limit", path: () => "/accounts/log", history: false,
      render: (e, { link, date }) => ({
        title: `🔴 ${e.payload.who} opened ${REVEALS_PER_HOUR} passwords or codes in one hour`,
        lines: ["They can't open more until the hour is over.", `At: ${date(e.createdAt)}`, "If you didn't expect this, disable the user and change those passwords."],
        actions: [{ label: "Open the users", href: link("/admin/users") }],
      }),
    },
  },
  jobs: [],
};
