"use client";

import { Button, Empty } from "@/ui/kit";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <Empty>
      <p className="mb-4">Something went wrong while loading this page.</p>
      <Button onClick={reset}>Try again</Button>
    </Empty>
  );
}
