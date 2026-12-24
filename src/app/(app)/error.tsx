"use client";

import { CircleX } from "lucide-react";
import { Button, PageMessage } from "@/ui/kit";

export default function ErrorPage({ retry }: { retry: () => void }) {
  return (
    <PageMessage icon={CircleX} tone="bad" title="This page didn't load" action={<Button onClick={retry}>Try again</Button>}>
      Something went wrong on our side. Try again in a moment.
    </PageMessage>
  );
}
