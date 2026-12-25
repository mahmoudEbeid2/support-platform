import { UserError } from "@/core/errors";
import { can, type CurrentUser } from "@/core/permissions/can";
import { isUuid } from "@/core/validation";
import { getLink } from "@/modules/links/service";
import { Notice } from "@/ui/kit";
import { formContext } from "../accounts/context";
import { accountNames, type LinkContext } from "./context";
import { LinkPanel } from "./link-panel";

type Query = Record<string, string | string[] | undefined>;

/** The link in the address, next to the list. */
export async function OpenLink({ user, query, path, context, siteId }: { user: CurrentUser; query: Query; path: string; context: LinkContext | null; siteId?: string }) {
  const id = query.open;
  if (typeof id !== "string" || !isUuid(id)) return null;
  const link = await getLink(user, id).catch((err) => {
    if (err instanceof UserError) return null;
    throw err;
  });
  if (!link || (siteId && link.siteId !== siteId)) return <Notice tone="warn">This link is not here any more, or it is private.</Notice>;
  const [accounts, accountForm] = await Promise.all([context ? context.accounts : accountNames(user), context && !link.sourceAccountId ? formContext(user) : null]);
  const rest = new URLSearchParams(Object.entries(query).flatMap(([k, v]) => (k !== "open" && typeof v === "string" ? [[k, v]] : []))).toString();
  return <LinkPanel key={link.id} link={link} context={context} accounts={accounts} accountForm={accountForm} tz={user.workspace.timezone} mayTickets={can(user, "tickets.read")} siteId={siteId} closeTo={rest ? `${path}?${rest}` : path} />;
}
