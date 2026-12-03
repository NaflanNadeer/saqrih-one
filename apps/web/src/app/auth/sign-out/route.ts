import { sameOrigin, seeOther, sessionCookie } from "@/lib/actions";
import { oidcEnabled } from "@/lib/oidc";
import { config, sessionToken } from "@/lib/server";

export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return new Response("Forbidden", { status: 403 });
  const token = await sessionToken();
  // End the session on the server too, so a copied cookie stops working. The cookie is cleared either way.
  if (oidcEnabled && token) {
    await fetch(`${config.apiUrl}/auth/session`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } }).catch(() => undefined);
  }
  return seeOther("/sign-in", [sessionCookie(null)]);
}
