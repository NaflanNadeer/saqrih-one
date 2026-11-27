import { apiRaw, requireWorkspace } from "@/lib/server";

/** Proxies the API's CSV export, adding the session token server-side. Only the three report kinds. */
export async function GET(_req: Request, ctx: { params: Promise<{ kind: string }> }): Promise<Response> {
  const { kind } = await ctx.params;
  if (!["overdue", "expiring", "missing"].includes(kind)) return new Response("Not found", { status: 404 });
  const { base } = await requireWorkspace();
  const res = await apiRaw(`${base}/reports/${kind}?format=csv`);
  if (!res.ok) return new Response(res.status === 403 ? "Forbidden" : "Error", { status: res.status });
  return new Response(res.body, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": res.headers.get("content-disposition") ?? `attachment; filename="${kind}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
