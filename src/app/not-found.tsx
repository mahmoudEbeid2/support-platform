import type { Metadata } from "next";
import { Compass } from "lucide-react";
import { LinkButton, PageMessage } from "@/ui/kit";

export const metadata: Metadata = { title: "Page not found" };

/** For addresses that match no page at all. */
export default function NotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center p-4">
      <PageMessage icon={Compass} title="Page not found" action={<LinkButton href="/">Go to the start page</LinkButton>}>
        Nothing lives at this address. The link may be old or mistyped.
      </PageMessage>
    </main>
  );
}
