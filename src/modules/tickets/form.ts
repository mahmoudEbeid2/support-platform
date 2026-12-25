import { formJson } from "@/core/actions";
import type { NewTicket } from "./service";

/** What the new-ticket dialog sends. It is checked when the ticket is made. */
export function newTicketOf(fd: FormData) {
  const field = (name: string) => String(fd.get(name) ?? "");
  return { siteId: field("siteId"), type: field("type"), title: field("title"), description: field("description"), priority: field("priority"), dueAt: field("dueAt"), assigneeId: field("assigneeId"), labels: formJson(fd, "labels") ?? [], files: formJson(fd, "files") ?? [] } as NewTicket;
}
