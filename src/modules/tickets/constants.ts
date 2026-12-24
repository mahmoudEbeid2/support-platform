// Pure data: the browser uses it too.
export const TICKET_TYPES = ["design", "technical", "content", "domain", "other"] as const;
export type TicketType = (typeof TICKET_TYPES)[number];
export const TYPE_LABELS: Record<TicketType, string> = { design: "Design", technical: "Technical", content: "Content", domain: "Domain", other: "Other" };

export const TICKET_STATUSES = ["new", "in_progress", "waiting", "done"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const STATUS_LABELS: Record<TicketStatus, string> = { new: "Open", in_progress: "In progress", waiting: "Waiting", done: "Done" };

export const PRIORITIES = ["normal", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABELS: Record<Priority, string> = { normal: "Normal", high: "High", urgent: "Urgent" };

export const SOURCES = ["manual", "monitoring", "renewals"] as const;
export type TicketSource = (typeof SOURCES)[number];

export const EVENT_KINDS = ["created", "status", "assignee", "priority", "due", "comment_deleted", "labels"] as const;

export const MAX_LABELS = 10;
export const MAX_LABEL = 30;

export const MAX_FILES = 10;
export const MAX_FILE_MB = 20;
/** For the file picker. What a file really is, the server looks up inside it. */
export const FILE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "pdf", "docx", "xlsx", "pptx", "doc", "xls", "ppt", "zip", "mp4", "mov", "webm"] as const;

export const ticketPath = (number: number) => `/tickets/${number}`;
