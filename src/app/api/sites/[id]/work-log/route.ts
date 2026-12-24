import { z } from "zod";
import { getUser } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { can } from "@/core/permissions/can";
import { getSite } from "@/core/sites/service";
import { isUuid } from "@/core/validation";
import { workCsv } from "@/modules/worklog/csv";
import { listWork } from "@/modules/worklog/service";

const range = z.object({ from: z.iso.date(), to: z.iso.date() });

/** The work log of a site as CSV, for `?from=2026-12-01&to=2026-12-31`. */
export async function GET(req: Request, ctx: RouteContext<"/api/sites/[id]/work-log">) {
  const user = await getUser();
  if (!user) return new Response(null, { status: 401 });
  const { id } = await ctx.params;
  if (!isUuid(id) || !can(user, "worklog.read", { siteId: id })) return new Response(null, { status: 404 });
  const dates = range.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!dates.success) return new Response("Choose two dates.", { status: 400 });
  try {
    const { from, to } = dates.data;
    const site = await getSite(user, id);
    return new Response(workCsv(await listWork(user, id, { from, to })), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="work-log-${site.domain.replace(/[^a-z0-9.-]/gi, "_")}-${from}-${to}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    if (err instanceof UserError) return new Response(null, { status: 404 });
    throw err;
  }
}
