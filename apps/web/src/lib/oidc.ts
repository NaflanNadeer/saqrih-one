// Server-only: standard OpenID Connect sign-in, authorization code + PKCE (ADR-019). Tokens never reach the browser.
import { createHash, randomBytes } from "node:crypto";
import { config } from "./server";

export const OIDC_COOKIE = "saqrih_oidc";

const settings = {
  issuer: process.env.OIDC_ISSUER ?? "",
  clientId: process.env.OIDC_CLIENT_ID ?? "",
  clientSecret: process.env.OIDC_CLIENT_SECRET ?? "",
  /** This site's public origin. Fixed by configuration, never taken from the Host header. */
  // On Vercel, the production domain unless set.
  publicUrl: (process.env.WEB_PUBLIC_URL ?? (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "")).replace(/\/$/, ""),
};
/** Extra sign-in parameters that open the provider's own two-step set-up page. Keycloak: kc_action=CONFIGURE_TOTP */
const mfaSetup = process.env.OIDC_MFA_SETUP ?? "";
export const mfaSetupEnabled = Boolean(mfaSetup);
export const oidcEnabled = Boolean(settings.issuer && settings.clientId && settings.publicUrl);
const redirectUri = `${settings.publicUrl}/auth/oidc/callback`;

async function discover(): Promise<{ authorization_endpoint: string; token_endpoint: string; end_session_endpoint?: string }> {
  const res = await fetch(`${settings.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`discovery document: HTTP ${res.status} from ${settings.issuer}`);
  const d = (await res.json()) as { issuer?: string; authorization_endpoint: string; token_endpoint: string; end_session_endpoint?: string };
  // Issuers are public values; saying both makes a missing or extra trailing slash obvious in the logs.
  if (d.issuer !== settings.issuer) throw new Error(`OIDC_ISSUER is "${settings.issuer}" but the provider says "${d.issuer}": they must match exactly`);
  return d;
}

const random = () => randomBytes(32).toString("base64url");

/** Short-lived, httpOnly: ties the provider's answer to the browser that started the sign-in. */
export function oidcCookie(value: string | null): string {
  return `${OIDC_COOKIE}=${value ?? ""}; Path=/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=${value ? 600 : 0}${config.secureCookies ? "; Secure" : ""}`;
}

export async function startSignIn(setUpMfa = false): Promise<{ url: string; cookie: string }> {
  const d = await discover();
  const [state, nonce, verifier] = [random(), random(), random()];
  const url = new URL(d.authorization_endpoint);
  for (const [k, v] of Object.entries({
    response_type: "code",
    client_id: settings.clientId,
    redirect_uri: redirectUri,
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    prompt: "login", // shared office computers: signing out here must mean signing in again
  }))
    url.searchParams.set(k, v);
  if (setUpMfa) for (const [k, v] of new URLSearchParams(mfaSetup)) url.searchParams.set(k, v);
  return { url: url.toString(), cookie: oidcCookie(`${state}.${nonce}.${verifier}`) };
}

/** Code → ID token → our session. Returns the session, or an error code for the sign-in page. */
export async function finishSignIn(params: URLSearchParams, cookie: string | undefined): Promise<{ token: string; expiresIn: number } | { error: string }> {
  const [state, nonce, verifier] = (cookie ?? "").split(".");
  const code = params.get("code");
  if (!state || !nonce || !verifier || !code || params.get("state") !== state) return { error: "sign_in_failed" };
  try {
    const d = await discover();
    const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier });
    const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded" };
    if (settings.clientSecret) {
      headers.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(settings.clientId)}:${encodeURIComponent(settings.clientSecret)}`).toString("base64")}`;
    } else body.set("client_id", settings.clientId);
    const res = await fetch(d.token_endpoint, { method: "POST", headers, body, cache: "no-store", signal: AbortSignal.timeout(10_000) });
    const tokens = res.ok ? ((await res.json()) as { id_token?: string; refresh_token?: string }) : {};
    const idToken = tokens.id_token;
    if (!idToken) return { error: "sign_in_failed" };
    // Our session replaces the provider's. Left open, it would block the next person on a shared computer.
    if (d.end_session_endpoint && tokens.refresh_token) {
      const end = new URLSearchParams({ refresh_token: tokens.refresh_token });
      if (!settings.clientSecret) end.set("client_id", settings.clientId);
      await fetch(d.end_session_endpoint, { method: "POST", headers, body: end, cache: "no-store", signal: AbortSignal.timeout(5000) }).catch(() => undefined);
    }
    // Back from the provider's two-step set-up page (Keycloak): that visit did not use a code, so a fresh sign-in must.
    if (params.has("kc_action_status")) return { error: "again" };
    const s = await fetch(`${config.apiUrl}/auth/session`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken, nonce }), cache: "no-store" });
    const text = await s.text();
    if (!s.ok) process.stderr.write(`sign-in: the API answered ${s.status}: ${text.slice(0, 300)}` + "\n");
    const r = JSON.parse(text) as { token: string; expiresIn: number; error?: string };
    return s.ok ? r : { error: r.error === "not_invited" ? "not_invited" : "sign_in_failed" };
  } catch (e) {
    process.stderr.write(`sign-in callback failed: ${e instanceof Error ? e.message : "unknown error"}` + "\n");
    return { error: "provider_unavailable" };
  }
}
