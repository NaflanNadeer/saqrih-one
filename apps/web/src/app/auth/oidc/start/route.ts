import { seeOther } from "@/lib/actions";
import { oidcEnabled, startSignIn } from "@/lib/oidc";

/** A plain link, not a form: the CSP's form-action would block a form that ends at the provider. */
export async function GET(req: Request): Promise<Response> {
  if (!oidcEnabled) return new Response("Not found", { status: 404 });
  const s = await startSignIn(new URL(req.url).searchParams.get("setup") === "mfa").catch((e: unknown) => {
    // Shown in the hosting logs: why the provider could not be reached (no secrets in these messages).
    process.stderr.write(`sign-in start failed: ${e instanceof Error ? e.message : "unknown error"}` + "\n");
    return null;
  });
  return s ? seeOther(s.url, [s.cookie]) : seeOther("/sign-in?error=provider_unavailable");
}
