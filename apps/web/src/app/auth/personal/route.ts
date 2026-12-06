import { sameOrigin, seeOther, sessionCookie } from "@/lib/actions";
import { oidcEnabled } from "@/lib/oidc";
import { type Me, api, devSignInAllowed, devToken } from "@/lib/server";

/** Opens (once) and switches to the signed-in person's own personal space (M16.1). */
export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return new Response("Forbidden", { status: 403 });
  const { orgId } = await api<{ orgId: string }>("/me/personal", { method: "POST" });
  if (oidcEnabled) {
    await api("/auth/session", { method: "PUT", body: { orgId } });
    return seeOther("/family");
  }
  const me = await api<Me>("/me");
  if (!me.user || !devSignInAllowed(req.headers.get("host"))) return seeOther("/home?error=switch_unavailable");
  return seeOther("/family", [sessionCookie(await devToken(me.user.id, orgId))]);
}
