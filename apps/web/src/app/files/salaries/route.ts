import { apiRaw, requireWorkspace } from "@/lib/server";

/** The salary sheet to fill in. The API checks the permission and audits it. */
export async function GET(): Promise<Response> {
  const { base } = await requireWorkspace();
  const file = await apiRaw(`${base}/salaries.csv`);
  if (!file.ok) return new Response("Not available", { status: file.status });
  return new Response(file.body, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="salaries.csv"', "Cache-Control": "no-store" },
  });
}
