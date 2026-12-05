import { seeOther, uuidOr404 } from "@/lib/actions";
import { ApiError, apiRaw, requireWorkspace } from "@/lib/server";

/** The letter the app wrote for a request, for HR to check. If it can't be written, the request page says why. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const id = uuidOr404((await ctx.params).id);
    const { base } = await requireWorkspace();
    const file = await apiRaw(`${base}/staff-requests/${id}/letter`);
    if (file.status === 409) return seeOther(`/requests/${id}?error=${encodeURIComponent(((await file.json()) as { error: string }).error)}`);
    if (!file.ok) return new Response("Not available", { status: file.status });
    return new Response(file.body, {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": file.headers.get("content-disposition") ?? "attachment", "Cache-Control": "no-store" },
    });
  } catch (e) {
    if (e instanceof ApiError) return new Response("Not found", { status: 404 });
    throw e;
  }
}
