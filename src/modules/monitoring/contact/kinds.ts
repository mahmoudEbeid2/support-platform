// Pure data: the browser uses it too.
export const CONTACT_KINDS = ["email", "phone", "whatsapp", "address", "social"] as const;
export type ContactKind = (typeof CONTACT_KINDS)[number];
export const KIND_WORDS: Record<ContactKind, { one: string; many: string }> = {
  email: { one: "email", many: "Emails" },
  phone: { one: "phone number", many: "Phones" },
  whatsapp: { one: "WhatsApp number", many: "WhatsApp" },
  address: { one: "address", many: "Address" },
  social: { one: "social link", many: "Social links" },
};
/** What is right for a site, as people read it. */
export type ContactValues = Record<ContactKind, string[]>;
export const NO_VALUES: ContactValues = { email: [], phone: [], whatsapp: [], address: [], social: [] };

/** A value that is not the right one. */
export interface Mismatch {
  kind: ContactKind;
  /** The same value written in another way has the same key. */
  key: string;
  value: string;
  expected?: string;
  /** Pages that show it. */
  pages: number;
}
export interface ContactSummary {
  /** Pages that were read, and how many the site has. */
  read: number;
  total: number;
  /** Pages with at least one mismatch. */
  wrongPages: number;
  mismatches: Mismatch[];
}
