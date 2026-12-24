interface Site {
  url: string;
  platform: "wordpress" | "other" | null;
  /** The links people saved on the site. */
  links: { label: string; url: string }[];
  /** Where we pay for the domain. */
  payUrl: string | null;
}

/** The two places people open the most. A saved link wins over what we can work out. */
export function quickLinks({ url, platform, links, payUrl }: Site) {
  const saved = (words: RegExp) => links.find((l) => words.test(`${l.label} ${l.url}`))?.url ?? null;
  return {
    admin: saved(/\bwp-(admin|login)\b/i) ?? (platform === "wordpress" ? new URL("/wp-admin/", url).href : null),
    panel: saved(/cpanel|hpanel|plesk|directadmin|\bhosting\b|:208[2367]\b/i) ?? payUrl,
  };
}
