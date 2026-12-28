/** "Tickets 4", one under the other. */
export const Counts = ({ items }: { items: [string, number][] }) => (
  <dl className="divide-y divide-line rounded-control border border-line">
    {items.map(([what, n]) => (
      <div key={what} className="flex items-baseline justify-between gap-4 px-3 py-1.5">
        <dt className="min-w-0 text-fg-2">{what}</dt>
        <dd className="num shrink-0">{n.toLocaleString("en")}</dd>
      </div>
    ))}
  </dl>
);
