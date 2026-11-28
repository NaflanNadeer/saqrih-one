import { apiRaw, requireWorkspace } from "@/lib/server";

/** Proxies the import error report (row, column, problem; never the submitted values). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return new Response("Not found", { status: 404 });
  const { base } = await requireWorkspace();
  const res = await apiRaw(`${base}/employee-imports/${id}/errors.csv`);
  if (!res.ok) return new Response("Not available", { status: res.status === 403 ? 403 : 404 });
  return new Response(res.body, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="import-errors.csv"', "Cache-Control": "no-store" },
  });
}
