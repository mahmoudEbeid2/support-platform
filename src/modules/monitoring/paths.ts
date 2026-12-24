/** The tab of a site's page with "Intentional change" for a baseline: dns, sitemap or woo. */
export const changePath = (siteId: string, kind: string) => `/sites/${siteId}/${kind === "dns" ? "renewals" : "content"}#${kind}`;
