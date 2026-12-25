import type { LinkView } from "./service";

/** The design of a site to show first. A pinned one says which matters when there are several. */
export const currentDesign = (links: LinkView[]) =>
  links.filter((l) => l.type === "design" && l.status === "current").sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.version.at.getTime() - a.version.at.getTime())[0];
