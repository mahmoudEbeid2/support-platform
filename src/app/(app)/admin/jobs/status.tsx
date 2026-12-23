import { Badge, type Tone } from "@/ui/kit";

const tones: Record<string, Tone> = { success: "good", partial: "warn", failed: "bad", running: "neutral" };
export const RunStatus = ({ status }: { status: string }) => <Badge tone={tones[status]}>{status}</Badge>;
