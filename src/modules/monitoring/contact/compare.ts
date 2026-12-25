import type { PageFinding, WpObject } from "@/core/pages/findings";
import { networkOf, readValue, sameAddress, type Found } from "./extract";
import { CONTACT_KINDS, KIND_WORDS, type ContactKind, type ContactSummary, type ContactValues, type Mismatch } from "./kinds";

/** What a crawl saw. Pages are numbers in `pages`, because every value is on most of them. */
export interface ContactData {
  total: number;
  pages: { url: string; object?: WpObject }[];
  values: { kind: ContactKind; key: string; value: string; on: { page: number; text?: string }[] }[];
}
export interface Profile {
  /** Found, not confirmed. */
  suggested?: ContactValues | null;
  values: ContactValues;
  /** `kind:key` of extra values that are fine. */
  ignored: string[];
}
export const idOf = (v: { kind: string; key: string }) => `${v.kind}:${v.key}`;

export function collectValues(total: number, pages: { url: string; object?: WpObject; found: Found[] }[]): ContactData {
  const values = new Map<string, ContactData["values"][number]>();
  pages.forEach(({ found }, page) => {
    for (const { kind, key, value, text } of found) {
      const v = values.get(idOf({ kind, key })) ?? { kind, key, value, on: [] };
      v.on.push({ page, ...(text && { text }) });
      values.set(idOf(v), v);
    }
  });
  return { total, pages: pages.map(({ url, object }) => ({ url, ...(object && { object }) })), values: [...values.values()] };
}

/** Which of what we saw is not in the profile, and the pages of each. A kind without a right value is not judged. */
export function compareContacts(data: ContactData, { values, ignored }: Profile): { summary: ContactSummary; findings: PageFinding[] } {
  const right = Object.fromEntries(CONTACT_KINDS.map((kind) => [kind, values[kind].flatMap((v) => readValue(kind, v) ?? [])])) as Record<ContactKind, { key: string; value: string }[]>;
  const skip = new Set(ignored);
  const wrong: (Mismatch & { on: ContactData["values"][number]["on"] })[] = [];
  for (const v of data.values) {
    if (skip.has(idOf(v))) continue;
    let of = right[v.kind];
    // One number for both is normal, so either list is good. The page is wrong only when it is in none.
    if (v.kind === "phone" || v.kind === "whatsapp") {
      if ([...right.phone, ...right.whatsapp].some((r) => r.key === v.key)) continue;
      if (!of.length) of = v.kind === "whatsapp" ? right.phone : [];
    }
    // Only the accounts we know: a shop links to other people's too.
    if (v.kind === "social") of = of.filter((r) => networkOf(r.key) === networkOf(v.key));
    if (!of.length || of.some((r) => r.key === v.key || (v.kind === "address" && sameAddress(r.key, v.key)))) continue;
    const near = v.kind === "email" ? of.find((r) => r.key.split("@")[0] === v.key.split("@")[0]) : undefined;
    wrong.push({ kind: v.kind, key: v.key, value: v.value, expected: (near ?? of[0]!).value, pages: v.on.length, on: v.on });
  }
  wrong.sort((a, b) => b.pages - a.pages || a.key.localeCompare(b.key));
  // A page once, with everything that is wrong on it.
  const byPage = new Map<number, PageFinding>();
  for (const w of wrong) {
    for (const { page, text } of w.on) {
      const old = byPage.get(page);
      const at = data.pages[page]!;
      if (!old) byPage.set(page, { url: at.url, ...(at.object && { object: at.object }), found: w.value, expected: w.expected, ...(text && { text }) });
      else {
        old.found += `, ${w.value}`;
        if (!old.expected!.split(", ").includes(w.expected!)) old.expected += `, ${w.expected}`;
        old.text ??= text;
      }
    }
  }
  const findings = [...byPage].sort(([a], [b]) => a - b).map(([, f]) => f);
  return {
    summary: { read: data.pages.length, total: data.total, wrongPages: findings.length, mismatches: wrong.map(({ kind, key, value, expected, pages }) => ({ kind, key, value, expected, pages })) },
    findings,
  };
}

const plural = (n: number, one: string) => `${n.toLocaleString("en")} ${one}${n === 1 ? "" : "s"}`;
export function whatIsDifferent(mismatches: Pick<Mismatch, "kind">[]) {
  const kinds = [...new Set(mismatches.map((m) => m.kind))];
  if (kinds.length !== 1) return "different contact info";
  const word = KIND_WORDS[kinds[0]!].one;
  return `a different ${word}`;
}
/** "14 pages show a different email" */
export const mismatchText = (s: Pick<ContactSummary, "wrongPages" | "mismatches">) => `${plural(s.wrongPages, "page")} show${s.wrongPages === 1 ? "s" : ""} ${whatIsDifferent(s.mismatches)}`;
