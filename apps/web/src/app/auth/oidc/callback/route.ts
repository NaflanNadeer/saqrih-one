import { cookies } from "next/headers";
import { seeOther, sessionCookie } from "@/lib/actions";
import { finishSignIn, OIDC_COOKIE, oidcCookie, oidcEnabled } from "@/lib/oidc";

export async function GET(req: Request): Promise<Response> {
  if (!oidcEnabled) return new Response("Not found", { status: 404 });
  const r = await finishSignIn(new URL(req.url).searchParams, (await cookies()).get(OIDC_COOKIE)?.value);
  if ("error" in r) return seeOther(r.error === "again" ? "/sign-in?again=1" : `/sign-in?error=${r.error}`, [oidcCookie(null)]);
  return seeOther("/home", [oidcCookie(null), sessionCookie(r.token, r.expiresIn)]);
}
