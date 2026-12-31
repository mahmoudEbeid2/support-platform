import { isPublicIp } from "@/core/http/safe-fetch";
import type { SpamTest, Verdict } from "./words";

const verdict = (word: string | undefined): Verdict | undefined => (word === undefined ? undefined : word === "pass" ? "pass" : word === "none" ? "none" : "fail");

/** What the server that received an email wrote on it. */
export function readHeaders(raw: string): Omit<SpamTest, "folder" | "error"> {
  const lines = raw.split(/\r?\n\r?\n/)[0]!.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/).map((l) => /^([!-9;-~]+):\s*(.*)$/.exec(l)).filter((m) => m !== null).map((m) => [m[1]!.toLowerCase(), m[2]!] as const);
  const all = (name: string) => lines.filter(([n]) => n === name).map(([, v]) => v);
  // The first one is of the last server. The ones under it can be written by whoever sent the email.
  const results = all("authentication-results")[0] ?? all("arc-authentication-results")[0] ?? "";
  // There can be more than one signature. One that passes is enough.
  const signatures = [...results.matchAll(/\bdkim=(\w+)([^;]*)/gi)].map((m) => ({ verdict: verdict(m[1]!.toLowerCase())!, rest: m[2]! }));
  const signature = signatures.find((s) => s.verdict === "pass") ?? signatures[0];
  const own = all("dkim-signature")[0] ?? "";
  const selector = /\bheader\.s=([\w.-]+)/i.exec(signature?.rest ?? "")?.[1] ?? /(?:^|;)\s*s=([\w.-]+)/i.exec(own)?.[1];
  const domain = /\bheader\.d=([\w.-]+)/i.exec(signature?.rest ?? "")?.[1] ?? /\bheader\.i=[^@\s;]*@([\w.-]+)/i.exec(signature?.rest ?? "")?.[1] ?? /(?:^|;)\s*d=([\w.-]+)/i.exec(own)?.[1];
  const ip = [/\bdesignates ([\d.]+) as/i.exec(results)?.[1], /\bclient-ip=([\d.]+)/i.exec(all("received-spf")[0] ?? "")?.[1], ...all("received").map((r) => /\[(\d+\.\d+\.\d+\.\d+)\]/.exec(r)?.[1])].find((x) => x && isPublicIp(x));
  const score = /-?\d+(\.\d+)?/.exec(all("x-spam-score")[0] ?? "")?.[0] ?? /\bscore=(-?\d+(\.\d+)?)/i.exec(all("x-spam-status")[0] ?? "")?.[1] ?? /-?\d+/.exec(all("x-ms-exchange-organization-scl")[0] ?? "")?.[0];
  const spf = verdict((/\bspf=(\w+)/i.exec(results)?.[1] ?? /^(\w+)/.exec(all("received-spf")[0] ?? "")?.[1])?.toLowerCase());
  const dkim = signature?.verdict ?? (results ? "none" : undefined);
  const dmarc = verdict(/\bdmarc=(\w+)/i.exec(results)?.[1]?.toLowerCase());
  return { ...(spf && { spf }), ...(dkim && { dkim }), ...(dmarc && { dmarc }), ...(selector && { selector: selector.toLowerCase() }), ...(domain && { dkimDomain: domain.toLowerCase() }), ...(ip && { ip }), ...(score && { score }) };
}
