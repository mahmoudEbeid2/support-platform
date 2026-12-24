import type { ModuleManifest } from "@/core/modules/types";
import { ticketDefaults, ticketSettingsSchema, type TicketSettings } from "./config";
import { ticketPath } from "./constants";

/** One thing that happened on a ticket, in an email. */
export interface TicketUpdate {
  /** "Rahma replied". */
  what: string;
  text: string;
}

export const ticketsManifest: ModuleManifest<TicketSettings> = {
  key: "tickets",
  name: "Tickets",
  permissions: [
    { key: "tickets.read", label: "View tickets", siteScoped: true },
    { key: "tickets.create", label: "Open tickets", siteScoped: true },
    { key: "tickets.reply", label: "Reply to tickets", siteScoped: true },
    { key: "tickets.manage", label: "Assign tickets, change their status, priority and due date, and delete replies", siteScoped: true },
  ],
  defaultGrants: {
    admin: ["tickets.read", "tickets.create", "tickets.reply", "tickets.manage"],
    developer: ["tickets.read", "tickets.create", "tickets.reply", "tickets.manage"],
    designer: ["tickets.read", "tickets.create", "tickets.reply"],
  },
  nav: [
    { label: "Tickets", href: "/tickets", icon: "ticket", permission: "tickets.read", order: 15, keywords: "requests tasks support" },
    { label: "New request", href: "/tickets?new=1", icon: "plus", permission: "tickets.create", order: 59, searchOnly: true, keywords: "add ticket task" },
  ],
  siteTabs: [{ key: "tickets", label: "Tickets", permission: "tickets.read", order: 50 }],
  events: {
    /** Only carries an email to one person. */
    "tickets.ticket_update": {
      severity: "info", readPermission: "tickets.read",
      render: ({ payload: p }, { link }) => {
        const updates = (p.updates ?? []) as TicketUpdate[];
        const about = `#${p.number} ${p.title}`;
        return {
          title: updates.length === 1 ? `${updates[0]!.what}: ${about}` : `${updates.length} updates: ${about}`,
          lines: [...(p.site ? [`Site: ${p.site}`] : []), ...updates.map((u) => (u.text ? `${u.what}: ${u.text}` : u.what))],
          actions: [{ label: "Open the ticket", href: link(ticketPath(Number(p.number))) }],
        };
      },
    },
    "tickets.urgent_ticket": {
      severity: "critical", readPermission: "tickets.read",
      render: ({ payload: p }, { link }) => ({
        title: `🎫 New urgent ticket #${p.number}: ${p.title}`,
        lines: [...(p.site ? [`Site: ${p.site}`] : []), String(p.text), p.assignee ? `Assigned to ${p.assignee}` : "Nobody is assigned yet"],
        actions: [{ label: "Open the ticket", href: link(ticketPath(Number(p.number))) }],
      }),
    },
  },
  jobs: [
    { key: "tickets.due", label: "Tickets due tomorrow", cron: "0 9 * * *", timeoutSeconds: 120, retries: 2 },
    { key: "tickets.cleanup", label: "Unfinished uploads cleanup", cron: "50 3 * * *", timeoutSeconds: 300, retries: 2 },
  ],
  settings: { schema: ticketSettingsSchema, defaults: ticketDefaults },
};
