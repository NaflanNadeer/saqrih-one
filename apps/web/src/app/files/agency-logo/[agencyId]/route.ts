import { apiRaw, requireWorkspace } from "@/lib/server";

/** M17.3: an agency's logo, for the agency and its clients. The API decides who may see it. */
export async function GET(_req: Request, { params }: { params: Promise<{ agencyId: string }> }): Promise<Response> {
  const { agencyId } = await params;
  if (!/^[0-9a-f-]{36}$/.test(agencyId)) return new Response("Not found", { status: 404 });
  const { base } = await requireWorkspace();
  const r = await apiRaw(`${base}/agencies/${agencyId}/brand/logo`);
  const type = r.headers.get("content-type") ?? "";
  if (!r.ok || !/^image\/(png|jpeg)$/.test(type)) return new Response("Not found", { status: 404 });
  return new Response(r.body, { headers: { "Content-Type": type, "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'" } });
}
