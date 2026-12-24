import { Skeleton } from "@/ui/kit";

export default function Loading() {
  return (
    <div role="status" className="grid gap-4 lg:grid-cols-2">
      <span className="sr-only">Loading</span>
      <Skeleton className="h-48 rounded-card" />
      <Skeleton className="h-48 rounded-card" />
      <Skeleton className="h-64 rounded-card lg:col-span-2" />
    </div>
  );
}
