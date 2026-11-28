import { uuidOr404 } from "@/lib/actions";
import { ApiError, api, config, requireWorkspace, sessionToken } from "@/lib/server";

/**
 * Downloads an attachment through the web server: asks the API for a 5-minute link bound to this
 * user, then fetches it with the same session, so the link and the token never reach the browser.
 * Both steps are audited by the API.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ docId: string; attId: string }> }): Promise<Response> {
  const { docId, attId } = await ctx.params;
  try {
    uuidOr404(docId);
    uuidOr404(attId);
    const { base } = await requireWorkspace();
    const link = await api<{ url: string }>(`${base}/documents/${docId}/attachments/${attId}/download-link`, { method: "POST" });
    if (!/^\/files\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(link.url)) return new Response("Not found", { status: 404 });
    const file = await fetch(`${config.apiUrl}${link.url}`, { headers: { Authorization: `Bearer ${await sessionToken()}` }, cache: "no-store" });
    if (!file.ok) return new Response("Not available", { status: file.status === 410 ? 410 : 404 });
    return new Response(file.body, {
      status: 200,
      headers: {
        "Content-Type": file.headers.get("content-type") ?? "application/octet-stream",
        "Content-Disposition": file.headers.get("content-disposition") ?? "attachment",
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof ApiError) return new Response(e.status === 403 ? "Forbidden" : e.status === 409 ? "Not available yet" : "Not found", { status: e.status === 403 ? 403 : e.status === 409 ? 409 : 404 });
    throw e;
  }
}
