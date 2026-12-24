import { Skeleton } from "@/ui/kit";

/** While a list is loading. Its shape is the same as the lists: title, filters, table. */
export default function Loading() {
  return (
    <div role="status" className="space-y-4">
      <span className="sr-only">Loading</span>
      <Skeleton className="h-7 w-40" />
      <Skeleton className="h-9 w-full max-w-xl" />
      <Skeleton className="h-96 rounded-card" />
    </div>
  );
}
