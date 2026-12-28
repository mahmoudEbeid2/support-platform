/** What the notification rules call a check. */
const CHECK_KIND: Record<string, string> = {
  redirect: "redirect", must_contain: "required_text", slow: "slow", page_size: "page_shrunk",
  domain_status: "domain_changed", domain_lock: "domain_changed", domain_ns: "dns_changed", dns_a: "dns_changed", dns_mx: "dns_changed", dns_spread: "dns_changed", ssl: "ssl_broken",
  sitemap_broken: "sitemap_broken", sitemap_pages: "pages_missing", woo: "products_dropped", woo_api: "store_api", noindex: "noindex", contact: "contact_mismatch",
};
export const checkKind = (check: unknown) => `monitoring.${CHECK_KIND[String(check)] ?? "down"}`;
