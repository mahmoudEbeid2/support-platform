import { Globe, ShoppingCart } from "lucide-react";
import { Tooltip } from "./tooltip";

interface Platform { platform: "wordpress" | "other" | null; hasWoocommerce: boolean }

export const platformName = ({ platform, hasWoocommerce }: Platform) =>
  platform === "wordpress" ? (hasWoocommerce ? "WordPress + WooCommerce" : "WordPress") : platform === "other" ? "Not WordPress" : "Platform not known yet";

/** What the site is built with. The name is in the tooltip. */
export function PlatformIcon(p: Platform) {
  return (
    <Tooltip content={platformName(p)}>
      <span role="img" aria-label={platformName(p)} className="relative z-10 inline-flex shrink-0 items-center gap-1 text-hint">
        {p.platform === "wordpress" ? (
          <svg aria-hidden viewBox="0 0 16 16" className="size-3.5" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
            <circle cx={8} cy={8} r={7} />
            <path d="M4 5.5 6 11l2-4.5L10 11l2-5.5" />
          </svg>
        ) : <Globe size={14} aria-hidden />}
        {p.hasWoocommerce && <ShoppingCart size={14} aria-hidden />}
      </span>
    </Tooltip>
  );
}
