import { Compass } from "lucide-react";
import { LinkButton, PageMessage } from "@/ui/kit";

export default function NotFound() {
  return (
    <PageMessage icon={Compass} title="Page not found" action={<LinkButton href="/">Go to the start page</LinkButton>}>
      This page doesn&apos;t exist, or you don&apos;t have access to it.
    </PageMessage>
  );
}
