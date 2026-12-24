import { Badge } from "@/ui/kit";

/** Under an incident that never really happened. */
export const FalseAlarm = ({ by }: { by: string | null }) => <p className="mt-1"><Badge tone="off">Marked as false alarm{by && ` by ${by}`}</Badge></p>;
