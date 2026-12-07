import { UPDATE_SEEN_COOKIE, safeBack, sameOrigin, seeOther, str } from "@/lib/actions";
import { config } from "@/lib/server";

/** M17.6: remembers the newest product update the person dismissed, so the notice stays away until the next one. */
export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return new Response("Forbidden", { status: 403 });
  const form = await req.formData();
  const slug = str(form, "slug").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 100);
  const secure = config.secureCookies ? "; Secure" : "";
  return seeOther(safeBack(form.get("back")), [`${UPDATE_SEEN_COOKIE}=${slug}; Path=/; SameSite=Lax; HttpOnly; Max-Age=31536000${secure}`]);
}
