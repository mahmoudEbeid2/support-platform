import { Activity, CalendarClock, FileText, Gauge, KeyRound, Mail, MessagesSquare, Palette, Server, Ticket, type LucideIcon } from "lucide-react";
import type { NewsCategory } from "@/core/notifications/categories";
import { categoryColor, type Category } from "./charts";
import { cn } from "./cn";

/** There are four category colors. The icon tells the ones apart that share a color. */
export const NEWS_LOOK: Record<NewsCategory, { icon: LucideIcon; color: Category }> = {
  uptime: { icon: Activity, color: "uptime" },
  speed: { icon: Gauge, color: "speed" },
  renewals: { icon: CalendarClock, color: "renewals" },
  content: { icon: FileText, color: "content" },
  design: { icon: Palette, color: "speed" },
  email: { icon: Mail, color: "content" },
  tickets: { icon: Ticket, color: "renewals" },
  chat: { icon: MessagesSquare, color: "uptime" },
  vault: { icon: KeyRound, color: "content" },
  system: { icon: Server, color: "uptime" },
};

export function NewsIcon({ category, size = 16, className }: { category: NewsCategory; size?: number; className?: string }) {
  const { icon: Icon, color } = NEWS_LOOK[category];
  return <Icon size={size} aria-hidden style={categoryColor(color)} className={cn("shrink-0", className)} />;
}
