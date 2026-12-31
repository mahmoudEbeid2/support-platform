// Pure data: the browser uses it too.
export { TICKET_TYPES, TYPE_LABELS, type TicketType } from "@/core/notifications/categories";

export const TICKET_STATUSES = ["new", "in_progress", "waiting", "done"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const STATUS_LABELS: Record<TicketStatus, string> = { new: "Open", in_progress: "In progress", waiting: "Waiting", done: "Done" };

export const PRIORITIES = ["normal", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABELS: Record<Priority, string> = { normal: "Normal", high: "High", urgent: "Urgent" };

export const SOURCES = ["manual", "monitoring", "renewals"] as const;
export type TicketSource = (typeof SOURCES)[number];

export const EVENT_KINDS = ["created", "status", "assignee", "priority", "due", "comment_deleted", "labels", "type"] as const;

export const MAX_LABELS = 10;
export const MAX_LABEL = 30;

export const ticketPath = (number: number) => `/tickets/${number}`;
