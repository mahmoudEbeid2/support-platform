import { SearchX } from "lucide-react";
import { LinkButton, PageMessage } from "@/ui/kit";

export default function TicketNotFound() {
  return <PageMessage icon={SearchX} title="Ticket not found" action={<LinkButton href="/tickets" variant="secondary">All tickets</LinkButton>}>It doesn&apos;t exist, or it is about a site you can&apos;t open.</PageMessage>;
}
