import { sameOrigin, seeOther, sessionCookie, str } from "@/lib/actions";
import { type Me, api, devSignInAllowed, devToken } from "@/lib/server";

/**
 * Switches the active workspace. Only to a workspace the API lists for this user (/me). With the
 * development issuer this re-issues the token; with the real identity provider (ADR-004) the selected
 * workspace will be a claim chosen at the provider, so this handler will change then.
 */
export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return new Response("Forbidden", { status: 403 });
  const form = await req.formData();
  const orgId = str(form, "orgId");
  const me = await api<Me>("/me");
  if (!me.user || !me.workspaces.some((w) => w.orgId === orgId)) return seeOther("/home?error=unknown_workspace");
  if (!devSignInAllowed(req.headers.get("host"))) return seeOther("/home?error=switch_unavailable");
  const token = await devToken(me.user.id, orgId);
  return seeOther("/home", [sessionCookie(token)]);
}
