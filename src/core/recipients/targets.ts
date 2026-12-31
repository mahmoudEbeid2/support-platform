import { z } from "zod";
import { RESPONSIBILITIES } from "@/core/sites/constants";

/** Who should hear about something. Saved in rules, and the same everywhere. */
export const targetSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("team"), id: z.uuid() }),
  z.object({ type: z.literal("role"), id: z.uuid() }),
  z.object({ type: z.literal("user"), id: z.uuid() }),
  z.object({ type: z.literal("everyone") }),
  z.object({ type: z.literal("owners") }),
  /** The alert emails and the Telegram group in the settings. Without alert emails: every Owner. */
  z.object({ type: z.literal("alert_list") }),
  /** Only the Telegram group in the settings. */
  z.object({ type: z.literal("alert_group") }),
  /** Without a responsibility: everyone who is responsible for something on the site. */
  z.object({ type: z.literal("site_responsible"), responsibility: z.enum(RESPONSIBILITIES).optional() }),
  /** The alert list, but only when nobody else in the rule was found. */
  z.object({ type: z.literal("alert_fallback") }),
  z.object({ type: z.literal("ticket_assignee") }),
  /** Who asked for it: when it is answered or done. */
  z.object({ type: z.literal("ticket_requester") }),
  /** Whoever has to do something on the ticket now. */
  z.object({ type: z.literal("ticket_turn") }),
  z.object({ type: z.literal("ticket_watchers") }),
  z.object({ type: z.literal("mentioned_user") }),
]);
export type Target = z.infer<typeof targetSchema>;

/** They only mean something for one ticket or message. */
const PERSONAL: Target["type"][] = ["ticket_assignee", "ticket_requester", "ticket_turn", "ticket_watchers", "mentioned_user"];
export const isPersonal = (t: Target) => PERSONAL.includes(t.type);
