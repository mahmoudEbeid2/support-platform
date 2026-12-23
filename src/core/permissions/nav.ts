import type { NavItem } from "@/core/modules/types";
import { modules } from "@/registry";
import { can, type CurrentUser } from "./can";

/** Built from the registered modules, limited to what this user may open. */
export function navFor(user: CurrentUser) {
  const items = modules
    .flatMap((m) => m.nav)
    .filter((i) => can(user, i.permission))
    .sort((a, b) => a.order - b.order);
  const pick = (section: NavItem["section"]) =>
    items.filter((i) => (i.section ?? "main") === section).map(({ label, href, icon }) => ({ label, href, icon }));
  return { main: pick("main"), admin: pick("admin") };
}
