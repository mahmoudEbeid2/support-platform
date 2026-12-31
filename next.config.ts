import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: ["pg", "pg-boss", "undici", "imapflow"],
  // `next dev` would print what is sent to an action, and that can be a password.
  logging: { serverFunctions: false },
  experimental: { authInterrupts: true, serverActions: { bodySizeLimit: "5mb" } },
  async redirects() {
    // Old links in emails and bookmarks. The table with its filters is on the Sites page now, and the query stays in the address.
    const filters = ["q", "status", "client", "user", "registrar", "hosting", "columns"];
    return [
      ...["/dashboard", "/monitoring"].flatMap((source) => filters.map((key) => ({ source, has: [{ type: "query" as const, key }], destination: "/sites", permanent: false }))),
      { source: "/monitoring", destination: "/dashboard", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Reset/invite tokens live in the URL: never leak them to other sites.
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
    ];
  },
};

export default config;
