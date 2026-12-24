import type { NavItem } from "@/core/modules/types";
import { modules } from "@/registry";
import { can, canEverywhere, type CurrentUser } from "./can";

const view = ({ label, href, icon, keywords }: NavItem) => ({ label, href, icon, keywords });

/** Built from the registered modules, limited to what this user may open. */
export function navFor(user: CurrentUser) {
  const items = modules
    .flatMap((m) => m.nav)
    .filter((i) => (i.everywhere ? canEverywhere : can)(user, i.permission))
    .sort((a, b) => a.order - b.order);
  const pick = (section: NavItem["section"]) =>
    items.filter((i) => !i.searchOnly && (i.section ?? "main") === section).map(view);
  return { main: pick("main"), admin: pick("admin"), searchOnly: items.filter((i) => i.searchOnly).map(view) };
}
