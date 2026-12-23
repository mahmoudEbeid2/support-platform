import { isIP } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { connect } from "node:tls";
import { isPublicIp, safeLookup } from "@/core/http/safe-fetch";
import { applyExpiry } from "../expiry";
import { syncProblem } from "../problems";
import { sslInfo } from "../schema";
import type { HourlyCheck } from "./types";

export interface Certificate {
  validFrom: Date;
  validTo: Date;
  issuer: string;
  /** Null when browsers accept it. */
  invalid: string | null;
}

/** Rejects when there was no certificate to look at. */
export type TlsInspector = (host: string, signal: AbortSignal) => Promise<Certificate>;

const REASONS: Record<string, string> = {
  CERT_HAS_EXPIRED: "it has expired",
  CERT_NOT_YET_VALID: "it is not valid yet",
  ERR_TLS_CERT_ALTNAME_INVALID: "it belongs to another domain",
  DEPTH_ZERO_SELF_SIGNED_CERT: "it is self-signed",
  SELF_SIGNED_CERT_IN_CHAIN: "its chain ends in an unknown authority",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "its chain is incomplete",
  UNABLE_TO_GET_ISSUER_CERT: "its chain is incomplete",
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: "its chain is incomplete",
  CERT_REVOKED: "it was revoked",
};
export const sslReason = (code: string) => REASONS[code] ?? code;

export const inspectTls: TlsInspector = (host, signal) =>
  new Promise((resolve, reject) => {
    if (isIP(host.replace(/^\[|\]$/g, "")) && !isPublicIp(host.replace(/^\[|\]$/g, ""))) return reject(new Error(`${host} is a private address`));
    // Look at bad certificates too. Nothing is sent over this connection.
    const socket = connect({ host, port: 443, servername: isIP(host) ? undefined : host, lookup: safeLookup, rejectUnauthorized: false, timeout: 10_000 });
    const stop = (err: Error) => {
      socket.destroy();
      reject(err);
    };
    const onAbort = () => stop(signal.reason as Error);
    signal.addEventListener("abort", onAbort, { once: true });
    socket.once("close", () => signal.removeEventListener("abort", onAbort));
    socket.once("error", stop);
    socket.once("timeout", () => stop(new Error("Timed out")));
    socket.once("secureConnect", () => {
      const cert = socket.getPeerCertificate();
      // Node types it as an Error, but it is the error code.
      const code = socket.authorized ? null : String(socket.authorizationError);
      const validFrom = new Date(cert.valid_from);
      const validTo = new Date(cert.valid_to);
      if (Number.isNaN(validTo.getTime())) return stop(new Error("The server sent no certificate"));
      const issuer = [cert.issuer?.O, cert.issuer?.CN].flat().filter(Boolean).join(", ");
      resolve({ validFrom, validTo, issuer, invalid: code && sslReason(code) });
      socket.destroy();
    });
  });

/** Certificates that live this short are renewed by a program, about a month before they expire. */
const AUTOMATIC_DAYS = 100;
const AUTOMATIC_THRESHOLD = 14;

export const sslCheck: HourlyCheck = {
  key: "ssl",
  kinds: ["ssl"],
  async collect(site, { inspectTls: inspect, signal, confirmDelayMs, settings }) {
    const url = new URL(site.url);
    if (url.protocol !== "https:") {
      return async (tx, now) => syncProblem(tx, site, "ssl", null, now, { silent: true });
    }
    let cert: Certificate | undefined;
    let error = "";
    // Ask twice before we call it invalid or unreachable.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await sleep(confirmDelayMs, undefined, { signal });
      try {
        cert = await inspect(url.hostname, signal);
        if (!cert.invalid) break;
      } catch (err) {
        signal.throwIfAborted();
        error = (err as Error).message || "No connection";
      }
    }
    return async (tx, now) => {
      const set = cert
        ? { validTo: cert.validTo, issuer: cert.issuer, isValid: !cert.invalid, error: cert.invalid, checkedAt: now }
        : { error: error.slice(0, 300), checkedAt: now };
      await tx.insert(sslInfo).values({ siteId: site.id, workspaceId: site.workspaceId, ...set }).onConflictDoUpdate({ target: sslInfo.siteId, set });
      // A server that doesn't answer is the uptime check's business.
      if (!cert) return;
      await syncProblem(tx, site, "ssl", cert.invalid
        ? { severity: "critical", cause: `the certificate of ${url.hostname} is not valid: ${cert.invalid}`, lines: ["Visitors see a security warning instead of the site.", `Issuer: ${cert.issuer || "unknown"}`] }
        : null, now);
      const automatic = cert.validTo.getTime() - cert.validFrom.getTime() <= AUTOMATIC_DAYS * 86_400_000;
      await applyExpiry(tx, {
        workspaceId: site.workspaceId, kind: "ssl", id: site.id, siteId: site.id, name: url.hostname,
        expiresAt: cert.validTo, source: "certificate",
        thresholds: automatic ? settings.expiryDays.filter((d) => d <= AUTOMATIC_THRESHOLD) : settings.expiryDays,
      }, now);
    };
  },
};
