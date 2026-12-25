import { Link2, Plus } from "lucide-react";
import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { listLinks } from "@/modules/links/service";
import { Button, Empty, PageHeader } from "@/ui/kit";
import { linkContext } from "./context";
import { LinkLibrary } from "./library";
import { AddLinkDialog } from "./link-dialogs";
import { OpenLink } from "./open-link";

export const metadata: Metadata = { title: "Links" };

/** The links of every site this person sees, and those that belong to none. */
export default async function LinksPage({ searchParams }: PageProps<"/links">) {
  const [user, query] = [await requirePage("links.read"), await searchParams];
  const [links, context] = await Promise.all([listLinks(user), linkContext(user)]);
  const add = context && <AddLinkDialog context={context} trigger={<Button><Plus /> Add link</Button>} />;
  return (
    <>
      <PageHeader title="Links" sub="The designs, brand files, folders and staging sites of all sites.">{links.length > 0 && add}</PageHeader>
      {links.length ? <LinkLibrary all links={links} tz={user.workspace.timezone} /> : <Empty icon={Link2} action={add}>{add ? "Paste the link of a design, brand files, a folder or a staging site, and everyone finds it here." : "There are no links for you yet."}</Empty>}
      <OpenLink user={user} query={query} path="/links" context={context} />
    </>
  );
}
