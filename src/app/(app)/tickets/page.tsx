import { MessagesSquare } from "lucide-react";
import { Empty } from "@/ui/kit";

/** Next to the list, before a ticket is chosen. */
export default function TicketsPage() {
  return <Empty icon={MessagesSquare}>Choose a ticket to read it.</Empty>;
}
