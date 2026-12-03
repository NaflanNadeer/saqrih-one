import { sameOrigin, seeOther, sessionCookie, str } from "@/lib/actions";
import { oidcEnabled } from "@/lib/oidc";
import { type Me, api, devSignInAllowed, devToken } from "@/lib/server";

/**
 * Switches the active workspace. Only to a workspace the API lists for this user (/me). A real session
 * (ADR-019) is moved on the server; the development issuer re-issues its token.
 */
export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return new Response("Forbidden", { status: 403 });
  const form = await req.formData();
  const orgId = str(form, "orgId");
  const me = await api<Me>("/me");
  if (!me.user || !me.workspaces.some((w) => w.orgId === orgId)) return seeOther("/home?error=unknown_workspace");
  if (oidcEnabled) {
    await api("/auth/session", { method: "PUT", body: { orgId } });
    return seeOther("/home");
  }
  if (!devSignInAllowed(req.headers.get("host"))) return seeOther("/home?error=switch_unavailable");
  const token = await devToken(me.user.id, orgId);
  return seeOther("/home", [sessionCookie(token)]);
}
