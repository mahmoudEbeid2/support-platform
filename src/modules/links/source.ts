import type { LinkKind } from "./constants";

/** Where a link is from, read from its address alone. Pure: the dialogs use it while someone types. */

export const SOURCES = ["figma", "google_drive", "google_docs", "google_sheets", "google_slides", "dropbox", "onedrive", "sharepoint", "canva", "adobe_xd", "behance", "web"] as const;
export type SourceKey = (typeof SOURCES)[number];
/** `company`: its name in Accounts. */
export const SOURCE_INFO: Record<SourceKey, { label: string; company: string[] }> = {
  figma: { label: "Figma", company: ["Figma"] },
  google_drive: { label: "Google Drive", company: ["Google Drive", "Google", "Google Workspace"] },
  google_docs: { label: "Google Docs", company: ["Google Drive", "Google", "Google Workspace"] },
  google_sheets: { label: "Google Sheets", company: ["Google Drive", "Google", "Google Workspace"] },
  google_slides: { label: "Google Slides", company: ["Google Drive", "Google", "Google Workspace"] },
  dropbox: { label: "Dropbox", company: ["Dropbox"] },
  onedrive: { label: "OneDrive", company: ["OneDrive", "Microsoft", "Microsoft 365"] },
  sharepoint: { label: "SharePoint", company: ["SharePoint", "Microsoft", "Microsoft 365"] },
  canva: { label: "Canva", company: ["Canva"] },
  adobe_xd: { label: "Adobe XD", company: ["Adobe XD", "Adobe"] },
  behance: { label: "Behance", company: ["Behance", "Adobe"] },
  web: { label: "Website", company: [] },
};

export interface SourceMeta {
  /** What it is there: "Design file", "Folder". */
  what?: string;
  /** Its id at the source. The same file has the same one, whatever the rest of the address says. */
  file?: string;
  node?: string;
  version?: string;
  /** With `FIGMA_TOKEN`. */
  project?: string;
}
export interface Source { key: SourceKey; meta: SourceMeta }

/** The company itself or a part of it: never "figma.com.example.net". */
const on = (host: string, ...domains: string[]) => domains.some((d) => host === d || host.endsWith(`.${d}`));
const FIGMA: Record<string, string> = { file: "Design file", design: "Design file", proto: "Prototype", board: "FigJam board", slides: "Slides", make: "Figma Make", buzz: "Figma Buzz", site: "Figma Sites" };
const clean = (o: SourceMeta): SourceMeta => Object.fromEntries(Object.entries(o).filter(([, v]) => v));

/** Null when it isn't a web address. */
export function detectSource(address: string): Source | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const path = url.pathname.split("/").filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } });
  const q = (name: string) => url.searchParams.get(name) ?? undefined;
  const found = (key: SourceKey, meta: SourceMeta = {}): Source => ({ key, meta: clean(meta) });

  if (on(host, "figma.com")) {
    // Embedded: the real address is inside.
    if (path[0] === "embed" && q("url")) return detectSource(q("url")!) ?? found("figma");
    if (path[0] === "community") return found("figma", { what: "Community file", file: path[2] });
    const what = FIGMA[path[0] ?? ""];
    if (!what || !path[1]) return found("figma");
    const branch = path[2] === "branch" ? path[3] : undefined;
    return found("figma", { what, file: branch ?? path[1], node: q("node-id")?.replace(/^(\d+)-(\d+)$/, "$1:$2"), version: q("version-id") });
  }
  if (host === "docs.google.com" || host === "drive.google.com") {
    // "/u/1/": which of someone's accounts is open.
    const at = path.indexOf("d");
    const file = at >= 0 && path[at + 1] !== "e" ? path[at + 1] : undefined;
    if (host === "docs.google.com") {
      const key = ({ document: "google_docs", spreadsheets: "google_sheets", presentation: "google_slides" } as const)[path[0] ?? ""];
      return key ? found(key, { what: { google_docs: "Document", google_sheets: "Spreadsheet", google_slides: "Presentation" }[key], file }) : found("google_drive", { what: path[0] === "forms" ? "Form" : undefined, file });
    }
    const folder = path.indexOf("folders");
    if (folder >= 0) return found("google_drive", { what: "Folder", file: path[folder + 1] });
    return found("google_drive", file || q("id") ? { what: "File", file: file ?? q("id") } : {});
  }
  if (on(host, "dropbox.com", "db.tt")) {
    const isFolder = path[0] === "sh" || (path[0] === "scl" && path[1] === "fo") || path[0] === "home";
    const file = path[0] === "scl" ? path[2] : ["s", "sh"].includes(path[0] ?? "") ? path[1] : undefined;
    return found("dropbox", { what: isFolder ? "Folder" : path[0] === "paper" ? "Paper document" : file ? "File" : undefined, file });
  }
  if (on(host, "sharepoint.com")) return found("sharepoint", { what: path[0] === ":f:" ? "Folder" : { ":w:": "Word document", ":x:": "Excel sheet", ":p:": "Presentation", ":b:": "PDF", ":v:": "Video", ":i:": "Picture" }[path[0] ?? ""] });
  if (on(host, "onedrive.live.com", "1drv.ms") || host === "onedrive.com") return found("onedrive", { what: path[0] === "f" ? "Folder" : undefined, file: q("resid") ?? q("id") });
  if (on(host, "canva.com", "canva.link")) return found("canva", path[0] === "design" ? { what: "Design", file: path[1] } : path[0] === "folder" ? { what: "Folder", file: path[1] } : {});
  if (host === "xd.adobe.com") return found("adobe_xd", { what: path[0] === "spec" ? "Design specs" : "Prototype", file: path[1] });
  if (on(host, "behance.net")) return found("behance", path[0] === "gallery" ? { what: "Project", file: path[1] } : {});
  return found("web");
}

/** What someone most likely saves it as. */
export function kindOf(s: Source | null, address = ""): LinkKind {
  if (!s) return "other";
  if (s.key === "web" && /^https?:\/\/(www\.)?(staging|stage|dev|test|demo|preview)\d*[.-]/i.test(address.trim())) return "staging";
  if (["figma", "canva", "adobe_xd", "behance"].includes(s.key)) return "design";
  return s.key === "web" ? "other" : "files";
}

/** The name some addresses carry: ".../design/<id>/Homepage-v2" is "Homepage v2". For what doesn't tell its name. */
export function nameFromAddress(address: string): string {
  const s = detectSource(address);
  if (!s) return "";
  const path = new URL(address.trim()).pathname.split("/").filter(Boolean);
  const last = path.at(-1) ?? "";
  const named = s.key === "figma" ? path.length > 2 && !["branch", s.meta.file].includes(last) : s.key === "dropbox" ? /\.\w{2,5}$/.test(last) : s.key === "behance" && path.length > 2;
  if (!named) return "";
  try {
    return decodeURIComponent(last).replace(/[-_+]+/g, " ").trim().slice(0, 120);
  } catch {
    return "";
  }
}

export const sourceText = (key: SourceKey, meta: SourceMeta) => (meta.what ? `${SOURCE_INFO[key].label} · ${meta.what}` : SOURCE_INFO[key].label);
