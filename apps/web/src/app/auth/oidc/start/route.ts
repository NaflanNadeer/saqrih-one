import { seeOther } from "@/lib/actions";
import { oidcEnabled, startSignIn } from "@/lib/oidc";

/** A plain link, not a form: the CSP's form-action would block a form that ends at the provider. */
export async function GET(req: Request): Promise<Response> {
  if (!oidcEnabled) return new Response("Not found", { status: 404 });
  const s = await startSignIn(new URL(req.url).searchParams.get("setup") === "mfa").catch(() => null);
  return s ? seeOther(s.url, [s.cookie]) : seeOther("/sign-in?error=provider_unavailable");
}
