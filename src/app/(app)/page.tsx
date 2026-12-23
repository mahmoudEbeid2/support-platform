import { redirect } from "next/navigation";
import { requireUser } from "@/core/auth/session";
import { navFor } from "@/core/permissions/nav";
import { Empty } from "@/ui/kit";

// The monitoring dashboard takes this place in phase 2.
export default async function HomePage() {
  const nav = navFor(await requireUser());
  const first = [...nav.main, ...nav.admin][0];
  if (first) redirect(first.href);
  return <Empty>Your role doesn&apos;t give access to anything yet. Ask an admin.</Empty>;
}
