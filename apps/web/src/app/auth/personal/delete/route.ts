import { sameOrigin, seeOther, sessionCookie } from "@/lib/actions";
import { oidcEnabled } from "@/lib/oidc";
import { ApiError, api, config, requireWorkspace, sessionToken } from "@/lib/server";

/** M16.2: deletes the personal space for good, then ends the session, which pointed at it. */
export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return new Response("Forbidden", { status: 403 });
  const form = await req.formData();
  if (form.get("confirm") !== "yes") return seeOther("/family?error=confirm_required");
  const { base } = await requireWorkspace();
  try {
    await api(`${base}/personal`, { method: "DELETE", body: { confirm: true } });
  } catch (e) {
    if (e instanceof ApiError) return seeOther(`/family?error=${e.code}`);
    throw e;
  }
  const token = await sessionToken();
  if (oidcEnabled && token) {
    await fetch(`${config.apiUrl}/auth/session`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } }).catch(() => undefined);
  }
  return seeOther("/sign-in?deleted=1", [sessionCookie(null)]);
}
