export const INBOX_TABS = ["all", "uptime", "renewals", "content", "design", "email", "tickets", "mentions"] as const;
export type InboxTab = (typeof INBOX_TABS)[number];
export const isInboxTab = (v: unknown): v is InboxTab => INBOX_TABS.includes(v as InboxTab);
export const INBOX_TAB_LABELS: Record<InboxTab, string> = { all: "All", uptime: "Uptime", renewals: "Renewals", content: "Content", design: "Design", email: "Email", tickets: "Tickets", mentions: "Mentions" };
