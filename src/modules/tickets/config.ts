import { z } from "zod";

export const ticketSettingsSchema = z.object({
  /** Problems this bad open a ticket by themselves. Empty turns it off. */
  autoSeverities: z.array(z.enum(["critical", "warning"])),
});
export type TicketSettings = z.infer<typeof ticketSettingsSchema>;
export const ticketDefaults: TicketSettings = { autoSeverities: ["critical"] };
