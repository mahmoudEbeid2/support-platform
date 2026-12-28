import type { ModuleManifest } from "@/core/modules/types";
import { messagePath } from "./constants";

export const chatManifest: ModuleManifest = {
  key: "chat",
  name: "Chat",
  permissions: [
    { key: "chat.read", label: "Read the chat of the sites, and General for people who see every site", siteScoped: true },
    { key: "chat.write", label: "Write in the chat", siteScoped: true },
  ],
  defaultGrants: {
    admin: ["chat.read", "chat.write"],
    developer: ["chat.read", "chat.write"],
    designer: ["chat.read", "chat.write"],
  },
  nav: [{ label: "Chat", href: "/chat", icon: "chat", permission: "chat.read", order: 17, keywords: "messages talk team" }],
  siteTabs: [{ key: "chat", label: "Chat", permission: "chat.read", order: 45 }],
  kinds: { "chat.mention": { category: "chat", label: "You were mentioned in the chat" } },
  events: {
    /** Only carries an email to who was mentioned and didn't read it. */
    "chat.mentioned": {
      severity: "info", readPermission: "chat.read",
      push: ({ payload: p }) => ({ title: `${p.who} mentioned you`, body: `In ${p.channel}`, url: messagePath((p.siteId as string | null) ?? null, Number(p.seq)), tag: `chat:${p.messageId}`, category: "chat" }),
      mail: ({ payload: p }) => ({ category: "chat", tag: "Mention", about: `${p.who} in ${p.channel}`, lines: [String(p.text)], facts: [] }),
      render: ({ payload: p }, { link }) => ({
        title: `${p.who} mentioned you in ${p.channel}`,
        lines: [String(p.text)],
        actions: [{ label: "Open the chat", href: link(messagePath((p.siteId as string | null) ?? null, Number(p.seq))) }],
      }),
    },
  },
  jobs: [{ key: "chat.cleanup", label: "Unsent chat files cleanup", cron: "55 3 * * *", timeoutSeconds: 300, retries: 2 }],
};
