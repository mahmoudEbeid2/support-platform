// Pure data: manifests, the server and the browser use it.

/** What news is about. Rules, mutes and the tabs of the notification center go by it. */
export const NEWS_CATEGORIES = ["uptime", "speed", "renewals", "content", "design", "email", "tickets", "chat", "vault", "system"] as const;
export type NewsCategory = (typeof NEWS_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<NewsCategory, { label: string; hint: string }> = {
  uptime: { label: "Uptime", hint: "Sites that are down, blocked or show an error" },
  speed: { label: "Speed", hint: "Sites that got slow" },
  renewals: { label: "Renewals", hint: "Domains, certificates, hosting and DNS" },
  content: { label: "Content", hint: "Pages, products and what Google sees" },
  design: { label: "Design & links", hint: "Designs, reviews and links" },
  email: { label: "Email", hint: "Mailboxes of the sites" },
  tickets: { label: "Tickets", hint: "Requests, replies and work that is due" },
  chat: { label: "Chat", hint: "When someone mentions you" },
  vault: { label: "Vault security", hint: "Who looked at passwords and codes" },
  system: { label: "System", hint: "The monitor itself: jobs, network and sending" },
};

/** What a site that isn't live doesn't alert about. It still has to be paid for. */
export const LIVE_ONLY: readonly NewsCategory[] = ["uptime", "speed", "content"];

/** What a ticket is about. Here, because the rules can go by it. */
export const TICKET_TYPES = ["design", "technical", "content", "domain", "other"] as const;
export type TicketType = (typeof TICKET_TYPES)[number];
export const TYPE_LABELS: Record<TicketType, string> = { design: "Design", technical: "Technical", content: "Content", domain: "Domain", other: "Other" };

export const CHANNELS = ["in_app", "email", "telegram", "push"] as const;
export type Channel = (typeof CHANNELS)[number];
export const CHANNEL_LABELS: Record<Channel, string> = { in_app: "In the app", email: "Email", telegram: "Telegram", push: "Push" };

/** Where something critical rings until someone is on it: a site is down, or someone is at the passwords. The rest can wait for a person to look. */
export const ALARM_CATEGORIES: readonly NewsCategory[] = ["uptime", "vault"];

export const SEVERITIES = ["info", "warning", "critical"] as const;
export type NewsSeverity = (typeof SEVERITIES)[number];
export const SEVERITY_LABELS: Record<NewsSeverity, string> = { info: "Everything", warning: "Warnings and worse", critical: "Only critical" };

/** Some news is too important to switch off for oneself. */
export const canMute = (category: NewsCategory, severity?: NewsSeverity) => category !== "vault" && !(category === "uptime" && severity === "critical");
