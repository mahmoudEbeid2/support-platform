import Link from "next/link";
import { emailConfigured } from "@/core/settings/sending";
import type { CurrentUser } from "@/core/permissions/can";
import { Notice, textLink } from "@/ui/kit";

/** For Owners, until someone fills in the settings. */
export async function EmailOff({ user }: { user: CurrentUser }) {
  if (!user.isOwner || (await emailConfigured(user.workspace.id))) return null;
  return <Notice tone="error" title="Alerts can't be emailed"><Link href="/admin/settings/email" className={textLink}>Set up Email</Link> so people hear about problems outside the app too.</Notice>;
}
