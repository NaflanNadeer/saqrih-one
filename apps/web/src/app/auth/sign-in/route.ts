import { sameOrigin, seeOther, sessionCookie, str } from "@/lib/actions";
import { devPersonas, devSignInAllowed, devToken } from "@/lib/server";

/**
 * DEVELOPMENT AND LOCAL DEMO ONLY: sign in as one of the synthetic seed personas. 404 unless dev auth
 * is on and the request is addressed to this machine by a loopback name (see devSignInAllowed).
 */
export async function POST(req: Request): Promise<Response> {
  if (!devSignInAllowed(req.headers.get("host"))) return new Response("Not found", { status: 404 });
  if (!sameOrigin(req)) return new Response("Forbidden", { status: 403 });
  const form = await req.formData();
  const [userId, orgId] = str(form, "persona").split(":");
  // Only listed personas: the form cannot be used to mint a token for an arbitrary id.
  const ok = devPersonas().some((p) => p.userId === userId && p.orgId === orgId);
  if (!ok || !userId || !orgId) return seeOther("/sign-in?error=unknown_persona");
  const token = await devToken(userId, orgId);
  return seeOther("/home", [sessionCookie(token)]);
}
