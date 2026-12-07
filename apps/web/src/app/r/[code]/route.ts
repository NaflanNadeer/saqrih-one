import { config } from "@/lib/server";
import { REF_COOKIE } from "@/lib/site-url";

/** M17.2: a referral link. Remembers the code for 30 days, then shows the homepage. Nothing else is recorded. */
export async function GET(_req: Request, { params }: { params: Promise<{ code: string }> }): Promise<Response> {
  const code = (await params).code.toUpperCase();
  const headers = new Headers({ Location: "/" });
  if (/^[A-Z0-9]{8}$/.test(code)) headers.append("Set-Cookie", `${REF_COOKIE}=${code}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${config.secureCookies ? "; Secure" : ""}`);
  return new Response(null, { status: 303, headers });
}
