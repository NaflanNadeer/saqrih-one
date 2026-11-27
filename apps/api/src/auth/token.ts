import { SignJWT, jwtVerify } from "jose";

export interface VerifiedToken {
  userId: string;
  orgId: string | null;
  mfa: boolean;
}

/** Verifies bearer tokens. The production implementation arrives with the ADR-004 provider decision. */
export abstract class TokenVerifier {
  abstract verify(token: string): Promise<VerifiedToken>;
}

const ISSUER = "saqrih-dev-issuer";
const AUDIENCE = "saqrih-api";

/**
 * DEVELOPMENT ONLY. HS256 tokens signed with a local secret. Config validation refuses to start
 * the API with this enabled when NODE_ENV=production.
 */
export class DevTokenVerifier extends TokenVerifier {
  private readonly key: Uint8Array;

  constructor(secret: string) {
    super();
    this.key = new TextEncoder().encode(secret);
  }

  async issue(claims: VerifiedToken, ttlSeconds = 900): Promise<string> {
    return new SignJWT({ org: claims.orgId, amr: claims.mfa ? ["pwd", "mfa"] : ["pwd"] })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(claims.userId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${ttlSeconds}s`)
      .sign(this.key);
  }

  async verify(token: string): Promise<VerifiedToken> {
    const { payload } = await jwtVerify(token, this.key, { issuer: ISSUER, audience: AUDIENCE, algorithms: ["HS256"] });
    if (typeof payload.sub !== "string") throw new Error("token has no subject");
    const org = payload.org;
    const amr = Array.isArray(payload.amr) ? payload.amr : [];
    return { userId: payload.sub, orgId: typeof org === "string" ? org : null, mfa: amr.includes("mfa") };
  }
}
