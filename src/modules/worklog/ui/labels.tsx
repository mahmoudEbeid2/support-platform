import { FileText, PenTool, Search, Tag, Wrench, type LucideIcon } from "lucide-react";
import { WORK_LABELS, type WorkType } from "@/modules/worklog/constants";
import { Badge } from "@/ui/kit";

export const WORK_ICONS: Record<WorkType, LucideIcon> = { design: PenTool, technical: Wrench, content: FileText, seo: Search, other: Tag };
export const WorkBadge = ({ type }: { type: WorkType }) => <Badge icon={WORK_ICONS[type]}>{WORK_LABELS[type]}</Badge>;
