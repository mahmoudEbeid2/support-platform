"use client";

import { CircleX } from "lucide-react";
import { Button, Empty } from "@/ui/kit";

/** One tab didn't load. The header and the other tabs still work. */
export default function TabError({ retry }: { retry: () => void }) {
  return <Empty icon={CircleX} action={<Button variant="secondary" onClick={retry}>Try again</Button>}>This tab didn&apos;t load. Something went wrong on our side, try again in a moment.</Empty>;
}
