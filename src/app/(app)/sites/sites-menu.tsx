"use client";

import { Archive, Ellipsis, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button } from "@/ui/kit";
import { DropdownMenu } from "@/ui/menu";

/** What is needed now and then on the Sites page. */
export function SitesMenu({ canImport }: { canImport: boolean }) {
  const router = useRouter();
  return (
    <DropdownMenu
      trigger={<Button variant="secondary"><Ellipsis /> More</Button>}
      groups={[[
        ...(canImport ? [{ label: "Import", icon: Upload, onSelect: () => router.push("/sites/import") }] : []),
        { label: "Archived", icon: Archive, onSelect: () => router.push("/sites?status=archived") },
      ]]}
    />
  );
}
