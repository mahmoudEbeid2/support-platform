import { SearchX } from "lucide-react";
import { LinkButton, PageMessage } from "@/ui/kit";

export default function AccountNotFound() {
  return <PageMessage icon={SearchX} title="Account not found" action={<LinkButton href="/accounts" variant="secondary">All accounts</LinkButton>}>It doesn&apos;t exist, or it isn&apos;t for you.</PageMessage>;
}
