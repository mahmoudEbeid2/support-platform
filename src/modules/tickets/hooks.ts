import type { ModuleHooks } from "@/core/modules/types";
import { takeTicket } from "./auto";

export const ticketsHooks: ModuleHooks = { key: "tickets", eventAcked: (tx, user, event) => takeTicket(tx, user, event) };
