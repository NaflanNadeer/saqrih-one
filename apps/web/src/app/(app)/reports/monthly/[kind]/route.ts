import { apiRaw, requireWorkspace } from "@/lib/server";

/** Proxies a monthly CSV report. The API checks the permission for each report and audits the download. */
export async function GET(req: Request, ctx: { params: Promise<{ kind: string }> }): Promise<Response> {
  const { kind } = await ctx.params;
  const month = new URL(req.url).searchParams.get("month") ?? "";
  if (!["headcount", "leave", "attendance", "requests"].includes(kind) || !/^20[0-9]{2}-(0[1-9]|1[0-2])$/.test(month)) return new Response("Not found", { status: 404 });
  const { base } = await requireWorkspace();
  const res = await apiRaw(`${base}/reports/monthly/${kind}?month=${month}`);
  if (!res.ok) return new Response(res.status === 403 ? "Forbidden" : "Error", { status: res.status });
  return new Response(res.body, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": res.headers.get("content-disposition") ?? "attachment", "Cache-Control": "no-store" },
  });
}
