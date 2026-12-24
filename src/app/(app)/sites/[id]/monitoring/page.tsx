import { OldLink } from "./old-link";

/** Alerts sent before the page had tabs point here, with the card after the #. */
export default async function OldMonitoringPage({ params }: PageProps<"/sites/[id]/monitoring">) {
  return <OldLink siteId={(await params).id} />;
}
