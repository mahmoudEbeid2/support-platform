import { Link2, Plus } from "lucide-react";
import { localDay } from "@/core/validation";
import { currentDesign } from "@/modules/links/current";
import { getRedesign, redesignPeople } from "@/modules/links/redesign";
import { listLinks, type LinkView } from "@/modules/links/service";
import { RedesignCard, StartRedesign } from "@/modules/links/ui/redesign-card";
import { formatDate } from "@/ui/format";
import { Button, Empty } from "@/ui/kit";
import { Question } from "@/ui/question";
import { suggestPagesAction } from "../../../links/actions";
import { linkContext } from "../../../links/context";
import { LinkLibrary, PinnedLinks } from "../../../links/library";
import { AddLinkDialog } from "../../../links/link-dialogs";
import { OpenLink } from "../../../links/open-link";
import { loadTab } from "../load";

/** The current design, then what was pinned. */
function firstOnes(links: LinkView[]) {
  const live = links.filter((l) => l.status !== "archived");
  const pinned = live.filter((l) => l.isPinned);
  const design = currentDesign(links);
  return design ? [design, ...pinned.filter((l) => l.id !== design.id)] : pinned;
}

export default async function SiteLinksPage({ params, searchParams }: PageProps<"/sites/[id]/links">) {
  const { user, site, may } = await loadTab((await params).id, "links.read");
  const manage = may("links.manage") && !site.archivedAt;
  const [links, context, query, redesign, people] = await Promise.all([listLinks(user, { siteId: site.id }), manage ? linkContext(user) : null, searchParams, getRedesign(user, site.id), manage ? redesignPeople(user, site.id) : []]);
  const tz = user.workspace.timezone;
  const design = currentDesign(links);
  const first = firstOnes(links);
  const waiting = links.filter((l) => l.waiting && l.status !== "archived").length;
  const add = context && <AddLinkDialog context={context} siteId={site.id} trigger={<Button><Plus /> Add link</Button>} />;
  return (
    <div className="grid grid-cols-1 gap-4">
      <Question
        question="Where is the latest design and everything we use for this site?" tone={design ? "neutral" : "off"}
        answer={design ? `Current design: ${design.name} v${design.version.number}` : links.length ? "No current design yet" : "Nothing is saved yet"}
        hint={design && [`Updated ${formatDate(design.version.at, tz, false)}${design.version.by ? ` by ${design.version.by}` : ""}`, waiting && `${waiting} waiting for a review`].filter(Boolean).join(" · ")}
      >
        {manage && redesign?.status !== "running" && <StartRedesign siteId={site.id} people={people} suggest={suggestPagesAction.bind(null, site.id)} />}
        {links.length > 0 && add}
      </Question>
      {first.length > 0 && <PinnedLinks links={first} tz={tz} />}
      {redesign && <RedesignCard redesign={redesign} people={people} designs={links.filter((l) => l.type === "design" && l.status !== "archived").map(({ id, name }) => ({ id, name }))} today={localDay(new Date(), tz)} />}
      {links.length ? <LinkLibrary links={links} tz={tz} /> : <Empty icon={Link2} action={add}>{add ? "Paste the link of the design, the brand files, a folder or the staging site, and everyone finds it here." : "No links yet."}</Empty>}
      <OpenLink user={user} query={query} path={`/sites/${site.id}/links`} context={context} siteId={site.id} />
    </div>
  );
}
