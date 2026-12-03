import { randomBytes } from "node:crypto";
import { Body, Controller, Delete, ForbiddenException, HttpCode, NotFoundException, Post, Put, Req, ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import { errorResponseSchema, sessionCreateSchema, sessionSchema, sessionSwitchSchema } from "@saqrih/validation";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { DbService } from "../db/db.service";
import { type AppRequest, requireAuth } from "../http/request";
import { parseInput } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";
import { AuthOnly, Public } from "./guards";
import { OidcProvider, type OidcIdentity, ProviderUnavailable, sha256 } from "./oidc";

const err = (description: string) => ({ description, schema: errorResponseSchema });
export const SESSION_SECONDS = 8 * 3600;
const tokenHash = (req: AppRequest) => sha256((req.headers.authorization ?? "").slice("Bearer ".length));

/** Holds the provider, or null when OIDC is not configured (local development): then these routes are 404. */
export class OidcSettings {
  constructor(readonly provider: OidcProvider | null) {}
}

@Controller("auth/session")
export class SessionController {
  constructor(
    private readonly oidc: OidcSettings,
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  private provider(): OidcProvider {
    if (!this.oidc.provider) throw new NotFoundException({ error: "not_found" });
    return this.oidc.provider;
  }

  @Public()
  @Post()
  @HttpCode(200)
  @ApiDoc({
    tag: "auth",
    summary: "Exchange an identity provider's ID token for a session (invited people only)",
    body: sessionCreateSchema,
    responses: { 200: { description: "Session", schema: sessionSchema }, 401: err("sign_in_failed"), 403: err("not_invited"), 404: err("OIDC is not configured"), 503: err("provider_unavailable") },
  })
  async create(@Req() req: AppRequest, @Body() body: unknown) {
    const provider = this.provider();
    const input = parseInput(sessionCreateSchema, body);
    let id: OidcIdentity;
    try {
      id = await provider.verify(input.idToken, input.nonce);
    } catch (e) {
      if (e instanceof ProviderUnavailable) throw new ServiceUnavailableException({ error: "provider_unavailable" });
      throw new UnauthorizedException({ error: "sign_in_failed" });
    }
    const token = randomBytes(32).toString("base64url");
    const row = await this.db
      .run({ userId: "", orgId: null }, async (c) =>
        (
          await c.query<{ o_user_id: string }>("select * from app_sign_in($1, $2, $3, $4, $5, $6, $7, $8, $9)", [
            id.issuer, id.subject, id.email, id.emailVerified, id.name, sha256(token), sha256(input.nonce), id.mfa, SESSION_SECONDS,
          ])
        ).rows[0],
      )
      .catch((e: unknown) => {
        // A replayed ID token (or two first sign-ins at the same moment).
        if ((e as { code?: string }).code === "23505") throw new UnauthorizedException({ error: "sign_in_failed" });
        throw e;
      });
    await this.audit.record({
      actorUserId: row?.o_user_id ?? null, orgId: null, action: "session.create", resourceType: "session",
      resourceId: row?.o_user_id ?? "unknown", outcome: row ? "allowed" : "denied", requestId: req.requestId,
    });
    if (!row) throw new ForbiddenException({ error: "not_invited" });
    return { token, expiresIn: SESSION_SECONDS };
  }

  @Put()
  @AuthOnly()
  @ApiDoc({
    tag: "auth",
    summary: "Switch this session to another of my workspaces",
    body: sessionSwitchSchema,
    responses: { 200: { description: "OK", schema: sessionSwitchSchema }, 404: err("Not one of my workspaces") },
  })
  async switch(@Req() req: AppRequest, @Body() body: unknown) {
    this.provider();
    const auth = requireAuth(req);
    const { orgId } = parseInput(sessionSwitchSchema, body);
    const ok = await this.db.run({ userId: auth.userId, orgId: null }, async (c) => (await c.query<{ ok: boolean }>("select app_session_switch($1, $2) as ok", [tokenHash(req), orgId])).rows[0]?.ok);
    if (!ok) throw new NotFoundException({ error: "not_found" });
    return { orgId };
  }

  @Delete()
  @AuthOnly()
  @ApiDoc({ tag: "auth", summary: "Sign out: end this session now", responses: { 200: { description: "OK", schema: z.object({ signedOut: z.literal(true) }) }, 404: err("OIDC is not configured") } })
  async revoke(@Req() req: AppRequest) {
    this.provider();
    const auth = requireAuth(req);
    await this.db.run({ userId: auth.userId, orgId: null }, (c) => c.query("select app_session_revoke($1)", [tokenHash(req)]));
    await this.audit.record({ actorUserId: auth.userId, orgId: null, action: "session.revoke", resourceType: "session", resourceId: auth.userId, outcome: "allowed", requestId: req.requestId });
    return { signedOut: true as const };
  }
}
