import type { NextConfig } from "next";

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: ["pg", "pg-boss", "undici"],
  experimental: { authInterrupts: true, serverActions: { bodySizeLimit: "5mb" } },
  async redirects() {
    // Old links in emails and bookmarks. The filters in the address stay.
    return [{ source: "/monitoring", destination: "/dashboard", permanent: false }];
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
