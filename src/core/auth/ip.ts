/**
 * The visitor's address. `src/instrumentation-node.ts` only lets X-Forwarded-For through when it comes
 * from our proxy, and the proxy adds the address it sees at the end. What is before that can be
 * made up by the visitor.
 */
export const clientIp = (headers: Headers) => headers.get("x-forwarded-for")?.split(",").at(-1)?.trim().replace(/^::ffff:(?=\d+\.)/i, "") || "unknown";
