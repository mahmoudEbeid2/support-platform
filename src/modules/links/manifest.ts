import type { EventTypeDef, ModuleManifest } from "@/core/modules/types";
import { linkPath } from "./constants";

type P = Record<string, unknown>;
const path = ({ payload: p }: { payload: P }) => linkPath((p.siteId as string | null) ?? null, String(p.linkId));
const news = (kind: string, icon: string, title: (p: P) => string, lines: (p: P) => (string | false | null | undefined)[], extra: Partial<EventTypeDef> = {}): EventTypeDef => ({
  severity: "info", readPermission: "links.read", kind, path, ...extra,
  render: ({ payload: p, site }, { link }) => ({
    title: `${icon} ${site ? `${site.domain}: ` : ""}${title(p)}`,
    lines: lines(p).filter((l): l is string => !!l),
    actions: [{ label: "Open it", href: link(path({ payload: p })) }],
  }),
});
const changed = (p: P) => !!p.note && `What changed: ${p.note}`;

export const linksManifest: ModuleManifest = {
  key: "links",
  name: "Design & links",
  permissions: [
    { key: "links.read", label: "View designs and links", siteScoped: true },
    { key: "links.manage", label: "Add and change designs and links, and approve them", siteScoped: true },
  ],
  defaultGrants: { admin: ["links.read", "links.manage"], developer: ["links.read", "links.manage"], designer: ["links.read", "links.manage"] },
  nav: [],
  siteTabs: [{ key: "links", label: "Design & links", permission: "links.read", order: 27 }],
  kinds: {
    "links.new_version": { category: "design", label: "New version" },
    "links.review_requested": { category: "design", label: "Waiting for review" },
    "links.review_done": { category: "design", label: "Review done" },
    "links.stopped_opening": { category: "design", label: "Link stopped opening" },
    "links.archived": { category: "design", label: "Link archived" },
  },
  events: {
    "links.new_version": news("links.new_version", "🎨", (p) => `${p.name} has a new version, v${p.number}`, (p) => [`Added by ${p.who}${p.current ? ". It is the current one now." : "."}`, changed(p)]),
    "links.review_requested": news("links.review_requested", "👀", (p) => `${p.name} v${p.number} is waiting for a review`, (p) => [`${p.who} asks for a review.`, changed(p)]),
    "links.review_done": news("links.review_done", "✅", (p) => `${p.name} v${p.number} is approved`, (p) => [`${p.who} approved it. It is the current one now.`]),
    "links.archived": news("links.archived", "📦", (p) => `${p.name} was archived`, (p) => [`By ${p.who}.`]),
    "links.stopped_opening": news("links.stopped_opening", "🟡", (p) => `${p.name} stopped opening`, (p) => [String(p.reason), "It was deleted, moved or made private. Replace it with a new version, or archive it."], { severity: "warning", ackPermission: "links.manage", closeOnAck: true }),
    "links.opens_again": news("links.stopped_opening", "🟢", (p) => `${p.name} opens again`, () => [], { weight: "warning" }),
  },
  jobs: [{ key: "links.cleanup", label: "Unsaved link pictures cleanup", cron: "0 4 * * *", timeoutSeconds: 300, retries: 2 }],
};
