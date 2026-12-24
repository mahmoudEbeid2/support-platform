/** One problem, with all the pages it is about. */
export const problemPath = (siteId: string, incidentId: string) => `/sites/${siteId}/problems/${incidentId}`;

/** The tab of a site's page with "Intentional change" for a baseline: dns, sitemap or woo. */
export const changePath = (siteId: string, kind: string) => `/sites/${siteId}/${kind === "dns" ? "renewals" : "content"}#${kind}`;
