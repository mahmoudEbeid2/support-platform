import { ackEventAction } from "@/core/events/actions";
import type { listOpenEvents } from "@/core/events/inbox";
import { ActionButton } from "@/ui/form";
import { Badge, Card } from "@/ui/kit";

/** Hidden when no problem is open. */
export function OpenEvents({ events }: { events: Awaited<ReturnType<typeof listOpenEvents>> }) {
  if (!events.length) return null;
  return (
    <Card title={`Open events (${events.length})`} className="mb-5">
      <ul className="divide-y divide-line">
        {events.map((e) => (
          <li key={e.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
            <div className="min-w-0 flex-1">
              <p className="font-medium break-words">{e.title}</p>
              {e.lines.map((l, i) => <p key={i} className="break-words text-muted">{l}</p>)}
            </div>
            {e.canAck && <ActionButton action={ackEventAction.bind(null, e.id)}>Acknowledge</ActionButton>}
            {e.ackedAt && <Badge>{e.ackedBy ? `Acknowledged by ${e.ackedBy}` : "Acknowledged"}</Badge>}
          </li>
        ))}
      </ul>
    </Card>
  );
}
