import { Lock } from "lucide-react";
import { LinkButton, PageMessage } from "@/ui/kit";

export default function Forbidden() {
  return (
    <PageMessage icon={Lock} title="You can't open this page" action={<LinkButton href="/">Go to the start page</LinkButton>}>
      Your role doesn&apos;t include it. If you need it, ask an admin.
    </PageMessage>
  );
}
