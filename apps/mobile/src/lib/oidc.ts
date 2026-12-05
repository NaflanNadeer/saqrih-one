// Sign-in from the phone: authorization code + PKCE in the system browser (RFC 8252). The app is a public
// client and holds no secret. Nothing here depends on React Native, so it is tested against a real Keycloak.
export interface Provider {
  issuer: string;
  clientId: string;
  redirectUri: string;
  apiUrl: string;
  /** 32 random bytes, base64url. */
  random(): string;
  /** SHA-256, base64url. */
  sha256(text: string): Promise<string>;
  /** Opens the address in the system browser; the address it came back to, or null if the person closed it. */
  browser(url: string): Promise<string | null>;
}
export interface Session {
  token: string;
  expiresIn: number;
}

/** Our session, or null when the person gave up. Throws an Error whose message is a stable code. */
export async function signInWithProvider(p: Provider): Promise<Session | null> {
  const found = await fetch(`${p.issuer}/.well-known/openid-configuration`);
  const d = (await found.json()) as { issuer?: string; authorization_endpoint: string; token_endpoint: string; end_session_endpoint?: string };
  if (!found.ok || d.issuer !== p.issuer) throw new Error("provider_unavailable");

  const [state, nonce, verifier] = [p.random(), p.random(), p.random()];
  const query = new URLSearchParams({
    response_type: "code",
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: await p.sha256(verifier),
    code_challenge_method: "S256",
    prompt: "login",
  });
  const back = await p.browser(`${d.authorization_endpoint}?${query.toString()}`);
  if (!back) return null;
  const answer = new URLSearchParams(back.split("?")[1]?.split("#")[0] ?? "");
  const code = answer.get("code");
  if (!back.startsWith(`${p.redirectUri}?`) || !code || answer.get("state") !== state) throw new Error("sign_in_failed");

  const post = (url: string, fields: Record<string, string>) =>
    fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: p.clientId, ...fields }).toString() });
  const res = await post(d.token_endpoint, { grant_type: "authorization_code", code, redirect_uri: p.redirectUri, code_verifier: verifier });
  const tokens = (res.ok ? await res.json() : {}) as { id_token?: string; refresh_token?: string };
  if (!tokens.id_token) throw new Error("sign_in_failed");
  // Our session replaces the provider's, so signing out of the app is a real sign-out.
  if (d.end_session_endpoint && tokens.refresh_token) await post(d.end_session_endpoint, { refresh_token: tokens.refresh_token }).catch(() => undefined);

  const s = await fetch(`${p.apiUrl}/auth/session`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken: tokens.id_token, nonce }) });
  const body = (await s.json().catch(() => ({}))) as Partial<Session> & { error?: string };
  if (!s.ok || !body.token || !body.expiresIn) throw new Error(body.error ?? "sign_in_failed");
  return { token: body.token, expiresIn: body.expiresIn };
}
