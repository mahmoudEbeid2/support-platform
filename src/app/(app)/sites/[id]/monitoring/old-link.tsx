"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { textLink } from "@/ui/kit";

const TABS: Record<string, string> = { "#dns": "/renewals#dns", "#providers": "/renewals#providers", "#sitemap": "/content#sitemap", "#woo": "/content#woo" };

/** The server never sees what comes after the #, so the browser chooses the tab. */
export function OldLink({ siteId }: { siteId: string }) {
  const router = useRouter();
  useEffect(() => router.replace(`/sites/${siteId}${TABS[window.location.hash] ?? ""}`), [router, siteId]);
  return <p className="text-muted">This page has moved. <Link href={`/sites/${siteId}`} className={textLink}>Open the site</Link></p>;
}
