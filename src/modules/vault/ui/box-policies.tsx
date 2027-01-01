import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import type { PolicyOfBox } from "../cleanup/policies";
import { messagesText, sizeText } from "../cleanup/words";

/** What cleans up this mailbox by itself, and how the last time went. */
export const BoxPolicies = ({ policies, tz }: { policies: PolicyOfBox[]; tz: string }) => (
  <ul className="space-y-1">
    {policies.map((p) => (
      <li key={p.id} className="wrap-anywhere text-fg-2">
        {p.name} <span className="type-hint text-muted">· {p.when}{p.onlyLooks && " · only looks"}</span>
        <span className={`type-hint block ${p.last?.problem ? "text-warn-text" : "text-muted"}`}>
          {p.last ? <>Last run <RelativeTime date={p.last.at} exact={formatDate(new Date(p.last.at), tz)} />: {p.last.problem ?? (p.last.messages ? `${messagesText(p.last.messages)}, ${sizeText(p.last.bytes)}${p.last.dry ? " would go" : ""}` : "nothing to clean up")}</> : "Didn't run yet"}
        </span>
      </li>
    ))}
  </ul>
);
