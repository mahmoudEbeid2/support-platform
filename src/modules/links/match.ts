import { sameName } from "@/core/providers/same";
import { SOURCE_INFO, type SourceKey } from "./source";

export interface SourceAccount { id: string; name: string; provider: string }

/** The accounts a link can be from. The first name that fits decides, so a Figma link never offers an Adobe account. */
export function accountsFor<A extends SourceAccount>(source: SourceKey, accounts: A[]): A[] {
  for (const company of SOURCE_INFO[source].company) {
    const there = accounts.filter((a) => a.provider && sameName(a.provider, company));
    if (there.length) return there;
  }
  return [];
}
