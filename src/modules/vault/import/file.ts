import type { CFB as Container, WorkBook } from "xlsx";
import { UserError } from "@/core/errors";
import { MAX_BYTES, MAX_ROWS } from "./read";

/** Runs in the browser only. A workbook has sheets to choose from, everything else is text. */
export type Opened = { text: string } | { sheets: { name: string; rows: string[][] }[] };

export const ACCEPT = ".txt,.csv,.tsv,.xlsx,.xls,.docx";

/** Excel in Turkey and in the West saves CSV files without UTF-8. */
export function decodeText(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1254").decode(bytes);
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** Paragraphs are lines, and the cells of a table stand next to each other. */
const wordText = (xml: string) =>
  xml.replace(/<\/w:p>\s*<\/w:tc>/g, "\t").replace(/<w:tab\/>/g, "\t").replace(/<\/w:p>|<\/w:tr>|<w:(?:br|cr)\b[^>]*>/g, "\n").replace(/<[^>]*>/g, "")
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, e: string) => (e[0] === "#" ? String.fromCodePoint(e[1]!.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e] ?? all)))
    .replace(/\t+\n/g, "\n");

function sheetsOf(book: WorkBook, utils: typeof import("xlsx").utils) {
  return book.SheetNames.flatMap((name) => {
    const sheet = book.Sheets[name]!;
    if (!sheet["!ref"]) return [];
    const { s, e } = utils.decode_range(sheet["!ref"]);
    const rows: string[][] = [];
    for (let r = s.r; r <= e.r; r++) {
      const row: string[] = [];
      for (let c = s.c; c <= Math.min(e.c, s.c + 50); c++) {
        const cell = sheet[utils.encode_cell({ r, c })];
        // As it is shown, so "007" keeps its zeros. A long number isn't shown as "1.2E+11".
        row.push(!cell || cell.v === undefined ? "" : cell.t === "n" && /\dE[+-]/i.test(cell.w ?? "E+") ? String(cell.v) : String(cell.w ?? cell.v).trim());
      }
      if (row.some(Boolean)) rows.push(row);
    }
    return rows.length ? [{ name, rows }] : [];
  });
}

export async function openFile(name: string, data: ArrayBuffer): Promise<Opened> {
  if (data.byteLength > MAX_BYTES) throw new UserError("The file is larger than 2 MB. Split it into smaller ones.");
  const bytes = new Uint8Array(data);
  const type = /\.([a-z]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (["txt", "csv", "tsv"].includes(type)) return { text: decodeText(bytes) };
  if (type === "pdf") throw new UserError("A PDF can't be read here. Open it, copy the text, and paste it.");
  if (!["xlsx", "xls", "docx"].includes(type)) throw new UserError("Choose a .txt, .csv, .tsv, .xlsx, .xls or .docx file.");
  const xlsx = await import("xlsx");
  try {
    if (type === "docx") {
      const zip = (xlsx.CFB as typeof Container).read(bytes, { type: "array" });
      const page = (xlsx.CFB as typeof Container).find(zip, "/word/document.xml");
      if (page) return { text: wordText(new TextDecoder().decode(Uint8Array.from(page.content as unknown as number[]))) };
    } else {
      // One more than we take, so it is seen that there are too many.
      const sheets = sheetsOf(xlsx.read(bytes, { type: "array", sheetRows: MAX_ROWS + 100, cellHTML: false, cellFormula: false }), xlsx.utils);
      if (sheets.length) return { sheets };
    }
  } catch {
    // The library's words can hold what is in the file.
    throw new UserError("This file can't be opened. It may be damaged, or locked with a password.");
  }
  throw new UserError("There is nothing in this file.");
}
