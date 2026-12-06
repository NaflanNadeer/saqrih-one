import { apiRaw, requireWorkspace } from "@/lib/server";

/** M16.2: a copy of everything in the personal space. The API checks the permission and audits it. */
export async function GET(): Promise<Response> {
  const { base } = await requireWorkspace();
  const file = await apiRaw(`${base}/personal/export`);
  if (!file.ok) return new Response("Not available", { status: file.status });
  return new Response(file.body, {
    headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": 'attachment; filename="saqrih-one-my-data.json"', "Cache-Control": "no-store" },
  });
}
