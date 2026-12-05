import { createHash } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { DbService } from "../db/db.service";
import { TokenVerifier, type VerifiedToken } from "./token";

export const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

export interface OidcIdentity {
  issuer: string;
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  mfa: boolean;
}

export class ProviderUnavailable extends Error {}

/** Verifies ID tokens from any standard OpenID Connect provider (ADR-019). Keys come from its discovery document. */
export class OidcProvider {
  private keys: ReturnType<typeof createRemoteJWKSet> | null = null;

  constructor(
    private readonly issuer: string,
    /** The web client and, when configured, the mobile app's. */
    private readonly clientIds: string[],
    /** `acr` values that mean multi-factor, for providers that do not send `amr: ["mfa"]`. */
    private readonly mfaAcr: string[],
  ) {}

  private async keySet() {
    if (this.keys) return this.keys;
    try {
      const res = await fetch(`${this.issuer.replace(/\/$/, "")}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(5000), redirect: "error" });
      const doc = (await res.json()) as { issuer?: string; jwks_uri?: string };
      if (!res.ok || doc.issuer !== this.issuer || !doc.jwks_uri) throw new Error("bad discovery document");
      const uri = new URL(doc.jwks_uri);
      if (uri.protocol !== "https:" && !this.issuer.startsWith("http://")) throw new Error("insecure jwks_uri");
      return (this.keys = createRemoteJWKSet(uri));
    } catch {
      throw new ProviderUnavailable("identity provider unavailable");
    }
  }

  async verify(idToken: string, nonce: string): Promise<OidcIdentity> {
    const { payload: p } = await jwtVerify(idToken, await this.keySet(), {
      issuer: this.issuer,
      audience: this.clientIds,
      algorithms: ["RS256", "PS256", "ES256"], // never HS256 or none
      maxTokenAge: "5m",
      clockTolerance: 30,
      requiredClaims: ["sub", "exp", "iat", "nonce"],
    });
    if (p.nonce !== nonce) throw new Error("nonce mismatch");
    if ((Array.isArray(p.aud) && p.aud.length > 1 && !p.azp) || (p.azp !== undefined && !this.clientIds.includes(p.azp as string))) throw new Error("wrong azp");
    return {
      issuer: this.issuer,
      subject: p.sub as string,
      email: typeof p.email === "string" ? p.email : null,
      emailVerified: p.email_verified === true,
      name: typeof p.name === "string" ? p.name : null,
      mfa: (Array.isArray(p.amr) && p.amr.includes("mfa")) || (typeof p.acr === "string" && this.mfaAcr.includes(p.acr)),
    };
  }
}

/** Our own opaque session tokens, looked up on every request, so sign-out takes effect at once. */
export class SessionVerifier extends TokenVerifier {
  constructor(private readonly db: DbService) {
    super();
  }

  async verify(token: string): Promise<VerifiedToken> {
    const row = await this.db.run({ userId: "", orgId: null }, async (c) =>
      (await c.query<{ o_user_id: string; o_org_id: string | null; o_mfa: boolean }>("select * from app_session_get($1)", [sha256(token)])).rows[0],
    );
    if (!row) throw new Error("no session");
    return { userId: row.o_user_id, orgId: row.o_org_id, mfa: row.o_mfa };
  }
}
