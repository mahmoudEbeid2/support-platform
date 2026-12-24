import { readFileStream, thumbnail } from "./store";

/** `bytes=0-99`. Null when there is none, or more than one. */
function parseRange(header: string | null, size: number): { start: number; end: number } | "bad" | null {
  const m = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start > end || start >= size ? "bad" : { start, end };
}

/** Someone uploaded it, so the browser may show pictures and videos, and only saves the rest. */
export async function fileResponse(req: Request, f: { key: string; name: string; mime: string; size: number }) {
  const params = new URL(req.url).searchParams;
  if (params.has("thumb") && f.mime.startsWith("image/")) {
    const small = await thumbnail(f.key);
    if (small) return new Response(new Uint8Array(small), { headers: { "Content-Type": "image/webp", "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff" } });
  }
  const range = parseRange(req.headers.get("range"), f.size);
  if (range === "bad") return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${f.size}` } });
  const body = await readFileStream(f.key, range ?? undefined);
  if (!body) return new Response("This file is not on the server any more.", { status: 404 });
  const show = /^(image|video)\//.test(f.mime) && !params.has("download");
  return new Response(body, {
    status: range ? 206 : 200,
    headers: {
      "Content-Type": f.mime,
      "Content-Length": String(range ? range.end - range.start + 1 : f.size),
      ...(range && { "Content-Range": `bytes ${range.start}-${range.end}/${f.size}` }),
      "Accept-Ranges": "bytes",
      "Content-Disposition": `${show ? "inline" : "attachment"}; filename="${f.name.replace(/[^\x20-\x7e]|["\\%]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(f.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      // Private, and the check of who may see it runs again every time it is opened.
      "Cache-Control": "private, no-cache",
      "Content-Security-Policy": "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
