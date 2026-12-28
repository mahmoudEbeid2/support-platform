import { and, eq, inArray, ne, or } from "drizzle-orm";
import { db } from "@/core/db/client";
import { inboxItems } from "@/core/inbox/schema";
import type { ModuleHooks } from "@/core/modules/types";
import { linkAccess, linkFiles, links, linkVersions, redesignPages, redesigns } from "./schema";

export const linksHooks: ModuleHooks = {
  key: "links",
  siteData: {
    rows({ id }) {
      const ours = db.select({ id: links.id }).from(links).where(eq(links.siteId, id));
      const versions = db.select({ id: linkVersions.id }).from(linkVersions).where(inArray(linkVersions.linkId, ours));
      return [
        { table: inboxItems, where: inArray(inboxItems.subjectId, ours), what: "Notifications" },
        { table: redesignPages, where: inArray(redesignPages.redesignId, db.select({ id: redesigns.id }).from(redesigns).where(eq(redesigns.siteId, id))) },
        { table: redesigns, where: eq(redesigns.siteId, id), what: "Redesigns" },
        { table: linkFiles, where: or(inArray(linkFiles.linkId, ours), inArray(linkFiles.versionId, versions))!, what: "Pictures of links", files: linkFiles.storageKey },
        { table: linkAccess, where: inArray(linkAccess.linkId, ours) },
        { table: linkVersions, where: inArray(linkVersions.linkId, ours), what: "Versions of links" },
        { table: links, where: eq(links.siteId, id), what: "Links and designs" },
      ];
    },
    async unlink(tx, { id }) {
      const ours = tx.select({ id: links.id }).from(links).where(eq(links.siteId, id));
      const others = tx.select({ id: redesigns.id }).from(redesigns).where(ne(redesigns.siteId, id));
      await tx.update(redesignPages).set({ linkId: null }).where(and(inArray(redesignPages.linkId, ours), inArray(redesignPages.redesignId, others)));
    },
  },
  ticketsDeleted: (tx, ids) => tx.update(linkVersions).set({ ticketId: null, ticketNumber: null }).where(inArray(linkVersions.ticketId, ids)),
};
