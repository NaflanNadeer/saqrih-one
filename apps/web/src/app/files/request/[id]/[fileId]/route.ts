import { uuidOr404 } from "@/lib/actions";
import { ApiError, apiRaw, requireWorkspace } from "@/lib/server";

/** A file on an employee request. The API checks whose it is, that the virus scan is clean, and audits it. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string; fileId: string }> }): Promise<Response> {
  try {
    const p = await ctx.params;
    const [id, fileId] = [uuidOr404(p.id), uuidOr404(p.fileId)];
    const { ws, base } = await requireWorkspace();
    const file = await apiRaw(`${base}/${ws.role === "employee_self" ? "self/requests" : "staff-requests"}/${id}/files/${fileId}`);
    if (!file.ok) return new Response("Not available", { status: file.status });
    return new Response(file.body, {
      headers: {
        "Content-Type": file.headers.get("content-type") ?? "application/octet-stream",
        "Content-Disposition": file.headers.get("content-disposition") ?? "attachment",
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof ApiError) return new Response("Not found", { status: 404 });
    throw e;
  }
}
