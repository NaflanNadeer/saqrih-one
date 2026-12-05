import { config } from "@/lib/server";

/**
 * Vercel's scheduler (vercel.json "schedules") calls this with `Authorization: Bearer CRON_SECRET`. The API is not
 * public, so this passes the call on to it; the API checks the secret itself (POST /internal/worker/run).
 */
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: Request): Promise<Response> {
  const auth = req.headers.get("authorization");
  if (!process.env.CRON_SECRET || !auth) return new Response("Not found", { status: 404 });
  const res = await fetch(`${config.apiUrl}/internal/worker/run`, { method: "POST", headers: { Authorization: auth }, cache: "no-store" }).catch(() => null);
  if (!res) return new Response("API unreachable", { status: 502 });
  return new Response(await res.text(), { status: res.status, headers: { "Content-Type": "application/json" } });
}
