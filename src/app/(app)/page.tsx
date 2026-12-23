import { redirect } from "next/navigation";
import { requireUser } from "@/core/auth/session";
import { navFor } from "@/core/permissions/nav";
import { Empty } from "@/ui/kit";

// Opens the first page of the menu: the monitoring dashboard for most roles.
export default async function HomePage() {
  const nav = navFor(await requireUser());
  const first = [...nav.main, ...nav.admin][0];
  if (first) redirect(first.href);
  return <Empty>Your role doesn&apos;t give access to anything yet. Ask an admin.</Empty>;
}
