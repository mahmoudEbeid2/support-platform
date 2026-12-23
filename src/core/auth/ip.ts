/**
 * Caddy drops X-Forwarded-For from outside and writes the real address, so the
 * last entry is the one we can trust.
 */
export const clientIp = (headers: Headers) => headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "unknown";
