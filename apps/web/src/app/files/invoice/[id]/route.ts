import { uuidOr404 } from "@/lib/actions";
import { ApiError, apiRaw, requireWorkspace } from "@/lib/server";

/** An invoice PDF. The API checks billing.manage and audits it. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const id = uuidOr404((await ctx.params).id);
    const { base } = await requireWorkspace();
    const file = await apiRaw(`${base}/billing/invoices/${id}/pdf`);
    if (!file.ok) return new Response("Not available", { status: file.status });
    return new Response(file.body, { headers: { "Content-Type": "application/pdf", "Content-Disposition": file.headers.get("content-disposition") ?? "attachment", "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof ApiError) return new Response("Not found", { status: 404 });
    throw e;
  }
}
