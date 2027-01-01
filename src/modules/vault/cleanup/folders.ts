import type { ListResponse } from "imapflow";
import { plain } from "@/ui/plain";
import type { CleanFolder, FolderRole } from "./words";

const FLAGS: Record<string, FolderRole> = { "\\Inbox": "inbox", "\\Junk": "junk", "\\Trash": "trash", "\\Sent": "sent", "\\Drafts": "drafts", "\\Archive": "archive" };

/** For servers that don't say what a folder is for. */
const NAMES: Partial<Record<FolderRole, string[]>> = {
  junk: ["Junk", "Spam", "Junk Email", "Junk E-mail", "Junk Mail", "Bulk Mail", "İstenmeyen", "İstenmeyen Posta", "İstenmeyen E-posta", "Önemsiz", "Önemsiz E-posta", "Gereksiz", "Gereksiz E-posta", "البريد العشوائي", "البريد المزعج", "البريد غير الهام", "البريد غير المرغوب فيه", "غير مرغوب فيه", "سبام"],
  trash: ["Trash", "Deleted", "Deleted Items", "Deleted Messages", "Bin", "Çöp", "Çöp Kutusu", "Silinmiş", "Silinmiş Öğeler", "Silinen Öğeler", "Silinenler", "المهملات", "سلة المهملات", "المحذوفات", "العناصر المحذوفة", "الرسائل المحذوفة"],
  sent: ["Sent", "Sent Items", "Sent Messages", "Sent Mail", "Gönderilmiş", "Gönderilmiş Öğeler", "Gönderilmiş Postalar", "Gönderilen", "Gönderilenler", "Gönderilen Postalar", "المرسل", "المرسلة", "البريد المرسل", "البريد الصادر", "العناصر المرسلة", "الرسائل المرسلة"],
  drafts: ["Draft", "Drafts", "Taslak", "Taslaklar", "مسودات", "المسودات"],
  archive: ["Archive", "Archives", "Arşiv", "Arşivler", "الأرشيف", "أرشيف"],
};
const tidy = (name: string) => plain(name).replace(/[\s_-]+/g, " ").trim();
const BY_NAME = new Map(Object.entries(NAMES).flatMap(([role, names]) => names.map((n) => [tidy(n), role as FolderRole] as const)));

type Listed = Pick<ListResponse, "path" | "name" | "parent" | "flags" | "specialUse" | "specialUseSource">;
const atTop = (f: Listed) => f.parent.every((p) => /^(inbox|\[(gmail|google mail)\])$/i.test(p));

function roleOf(f: Listed): FolderRole {
  if (/^inbox$/i.test(f.path)) return "inbox";
  const told = f.specialUse && f.specialUseSource !== "name" ? FLAGS[f.specialUse] : undefined;
  if (told) return told;
  const guess = BY_NAME.get(tidy(f.name)) ?? (f.specialUse ? FLAGS[f.specialUse] : undefined) ?? "other";
  // "Clients/Deleted" is a folder of theirs, and not one to empty. To leave one alone, any place is good enough.
  return (guess === "junk" || guess === "trash") && !atTop(f) ? "other" : guess;
}

const ORDER: FolderRole[] = ["inbox", "junk", "trash", "other", "sent", "archive", "drafts"];
/** The real folders, and what each is for. "All mail" and "Starred" of Gmail only show messages that are somewhere else. */
export function readFolders(list: Listed[]): CleanFolder[] {
  const real = list.filter((f) => !["\\Noselect", "\\NonExistent"].some((x) => [...f.flags].some((y) => y.toLowerCase() === x.toLowerCase())) && !["\\All", "\\Flagged", "\\Important"].includes(f.specialUse ?? "") && !f.flags.has("\\All") && !f.flags.has("\\Important"));
  const roles = new Map(real.map((f) => [f.path, roleOf(f)]));
  // What is inside Sent, Drafts or Archive is as precious as they are.
  const inherited = (f: Listed) => list.find((p) => p.path !== f.path && f.parent.length > 0 && p.parent.length < f.parent.length && [...p.parent, p.name].every((x, i) => x === f.parent[i]) && ["sent", "drafts", "archive"].includes(roles.get(p.path) ?? ""));
  return real
    .map((f) => {
      const role = roles.get(f.path)!;
      const above = role === "other" ? inherited(f) : undefined;
      return { path: f.path, name: /^inbox$/i.test(f.path) ? "Inbox" : [...f.parent.filter((p) => !/^(inbox|\[(gmail|google mail)\])$/i.test(p)), f.name].join(" / "), role: above ? roles.get(above.path)! : role };
    })
    .sort((a, b) => ORDER.indexOf(a.role) - ORDER.indexOf(b.role) || a.name.localeCompare(b.name));
}

/** Where messages are moved to: the one the server calls the trash, or the first that is called like one. */
export const trashOf = (list: Listed[], folders: CleanFolder[]) =>
  list.find((f) => f.specialUse === "\\Trash" && f.specialUseSource !== "name" && folders.some((x) => x.path === f.path))?.path ?? folders.find((f) => f.role === "trash" && tidy(f.name) === "trash")?.path ?? folders.find((f) => f.role === "trash")?.path ?? null;
