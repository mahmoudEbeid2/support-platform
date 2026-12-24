"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

/** On a phone the list is another page. Its filters are still in the address. */
export function BackToList() {
  const params = new URLSearchParams(useSearchParams());
  params.delete("log");
  return <Link href={`/tickets${params.size ? `?${params}` : ""}`} className="type-label inline-flex items-center gap-1 text-muted hover:text-fg lg:hidden"><ArrowLeft size={14} aria-hidden className="rtl:rotate-180" /> All tickets</Link>;
}
