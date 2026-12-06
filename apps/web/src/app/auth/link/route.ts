import { sameOrigin, seeOther, sessionCookie, str } from "@/lib/actions";
import { oidcEnabled } from "@/lib/oidc";
import { ApiError, type Me, api, devSignInAllowed, devToken } from "@/lib/server";

/** M16.3: accepts an employer's link code, then opens that employer's workspace. */
export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return new Response("Forbidden", { status: 403 });
  const code = str(await req.formData(), "code");
  let orgId: string;
  try {
    orgId = (await api<{ orgId: string }>("/me/employer-links", { method: "POST", body: { code } })).orgId;
  } catch (e) {
    if (e instanceof ApiError) return seeOther(`/link?error=${e.status === 404 ? "invalid_code" : e.code}`);
    throw e;
  }
  if (oidcEnabled) {
    await api("/auth/session", { method: "PUT", body: { orgId } });
    return seeOther("/home");
  }
  const me = await api<Me>("/me");
  if (!me.user || !devSignInAllowed(req.headers.get("host"))) return seeOther("/link?flash=1");
  return seeOther("/home", [sessionCookie(await devToken(me.user.id, orgId))]);
}
