import { PassThrough, Readable } from "node:stream";
import { ZipFile } from "yazl";

/** A line that looks like the start of a message gets a ">" in front, so a message stays one message (mboxrd). */
export async function* asMbox(from: string, at: Date, body: AsyncIterable<Buffer> | Iterable<Buffer>): AsyncGenerator<Buffer> {
  // "Thu Jan 01 00:00:00 2027", as mail programs expect it.
  const [day, date, month, year, time] = at.toUTCString().replace(",", "").split(" ");
  yield Buffer.from(`From ${/^[\x21-\x7e]+$/.test(from) ? from : "MAILER-DAEMON"} ${day} ${month} ${date} ${time} ${year}\n`);
  let rest = "";
  let lineStart = true;
  const tidy = (text: string) => {
    const s = text.replace(/\r\n/g, "\n").replace(/(^|\n)(>*From )/g, (all, before: string, line: string, at: number) => (at === 0 && before === "" && !lineStart ? all : `${before}>${line}`));
    if (s) lineStart = s.endsWith("\n");
    return Buffer.from(s, "latin1");
  };
  for await (const chunk of body) {
    rest += chunk.toString("latin1");
    // Up to the last whole line. One that never ends isn't kept in memory.
    let cut = rest.lastIndexOf("\n") + 1;
    if (!cut && rest.length > 65_536) cut = rest.length - 1;
    if (!cut) continue;
    yield tidy(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) yield tidy(rest);
  yield Buffer.from(lineStart ? "\n" : "\n\n");
}

const BIG = 3 * 1024 ** 3;
/** One file for each folder, written while it is read: nothing of it touches the disk. */
export function zipOf(files: { name: string; bytes: number; data: () => AsyncIterable<Buffer> }[], onError: () => void): Readable {
  const zip = new ZipFile();
  const out = zip.outputStream as PassThrough;
  const fail = (err: Error) => {
    onError();
    out.destroy(err);
  };
  zip.on("error", fail);
  const used = new Set<string>();
  for (const f of files) {
    const base = f.name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, "_").replace(/^[. ]+|[. ]+$/g, "").slice(0, 120) || "folder";
    let name = base;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} (${i})`;
    used.add(name.toLowerCase());
    zip.addReadStreamLazy(`${name}.mbox`, { mtime: new Date(), forceZip64Format: f.bytes > BIG }, (done) => {
      const source = Readable.from(f.data(), { objectMode: false });
      source.on("error", fail);
      // They stopped the download.
      out.on("close", () => source.destroy());
      done(null, source);
    });
  }
  zip.end();
  return out;
}
