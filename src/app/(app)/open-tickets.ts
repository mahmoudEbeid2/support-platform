import { cache } from "react";
import { requireUser } from "@/core/auth/session";
import { openBySite } from "@/modules/tickets/open";

/** Of every site, once for each request: the search, the lists and the badges all read this. */
export const loadOpenTickets = cache(async () => openBySite(await requireUser()));
