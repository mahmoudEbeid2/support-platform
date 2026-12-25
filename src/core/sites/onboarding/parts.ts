/** What a new site gets, in the order of the checklist. Shared with the browser. `needs`: the modules that do it. */
export const ONBOARD_PARTS = {
  site: { label: "Checking the site", needs: [] },
  domain: { label: "Domain & registrar", needs: ["monitoring"] },
  dns: { label: "DNS & hosting", needs: ["monitoring"] },
  ssl: { label: "SSL", needs: ["monitoring"] },
  content: { label: "Pages & sitemap", needs: ["monitoring"] },
  contact: { label: "Contact info", needs: ["monitoring"] },
  accounts: { label: "Accounts", needs: ["monitoring", "vault"] },
} as const satisfies Record<string, { label: string; needs: readonly string[] }>;
export type OnboardPart = keyof typeof ONBOARD_PARTS;
export const PART_KEYS = Object.keys(ONBOARD_PARTS) as OnboardPart[];
export const isPart = (v: string): v is OnboardPart => v in ONBOARD_PARTS;

export interface PartState { status: "waiting" | "running" | "done" | "failed"; error?: string }
export type PartStates = Partial<Record<OnboardPart, PartState>>;

export const partsFor = (modules: ReadonlySet<string>) => PART_KEYS.filter((k) => ONBOARD_PARTS[k].needs.every((m) => modules.has(m)));
export const isOpen = (p: PartState | undefined) => p?.status === "waiting" || p?.status === "running";
export const failedParts = (parts: PartStates) => PART_KEYS.filter((k) => parts[k]?.status === "failed");
