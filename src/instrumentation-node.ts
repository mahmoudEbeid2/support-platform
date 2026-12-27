import { subscribe } from "node:diagnostics_channel";
import type { IncomingMessage } from "node:http";
import { networkInterfaces } from "node:os";
import { dropForgedHeaders, trustedProxies } from "@/core/http/trusted-proxy";

const trusted = trustedProxies(process.env.TRUSTED_PROXIES, networkInterfaces());

// Node tells this for every request, before Next.js sees it. Next.js itself hides the address of the connection.
subscribe("http.server.request.start", (message) => {
  const { request } = message as { request: IncomingMessage };
  dropForgedHeaders(request.headers, request.socket.remoteAddress, trusted);
});
