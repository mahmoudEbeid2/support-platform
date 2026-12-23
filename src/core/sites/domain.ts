import { parse } from "tldts";
import { UserError } from "@/core/errors";

/** Accepts `example.com`, `www.example.com` or a full URL. */
export function parseDomain(input: string) {
  const raw = input.trim();
  let host: string;
  try {
    host = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname;
  } catch {
    throw new UserError(`"${raw}" is not a valid domain.`);
  }
  const domain = host.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  const info = parse(domain);
  if (info.isIp || !info.domain || !info.isIcann) throw new UserError(`"${raw}" is not a valid domain.`);
  return { domain, registrableDomain: info.domain };
}
