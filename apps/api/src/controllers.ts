import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  Post,
  Req,
  ServiceUnavailableException,
  UseGuards,
} from "@nestjs/common";
import { type BuiltInRoleKey, type OrgKind, type Permission, ROLE_ORG_KINDS } from "@saqrih/types";
import { devTokenRequestSchema, errorResponseSchema, inviteMemberSchema } from "@saqrih/validation";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { AuditService } from "./audit/audit.service";
import { AuthOnly, PermissionGuard, Public, RequirePermission, TenantGuard } from "./auth/guards";
import { DevTokenVerifier } from "./auth/token";
import { DbService } from "./db/db.service";
import { type AppRequest, requireAuth, requireTenant } from "./http/request";
import { ApiDoc } from "./openapi/api-doc";

const err = (description: string) => ({ description, schema: errorResponseSchema });

@Controller()
export class HealthController {
  constructor(private readonly db: DbService) {}

  @Public()
  @Get("health")
  @ApiDoc({
    tag: "platform",
    summary: "Liveness and database reachability",
    responses: { 200: { description: "OK", schema: z.object({ status: z.literal("ok") }) }, 503: err("Database unreachable") },
  })
  async health() {
    const ok = await this.db.ping().catch(() => false);
    if (!ok) throw new ServiceUnavailableException({ error: "db_unavailable" });
    return { status: "ok" };
  }
}

const meSchema = z.object({
  user: z.object({ id: z.string().uuid(), displayName: z.string() }).nullable(),
  activeOrgId: z.string().uuid().nullable(),
  workspaces: z.array(z.object({ orgId: z.string().uuid(), kind: z.string(), name: z.string(), role: z.string() })),
});

@Controller()
export class MeController {
  constructor(private readonly db: DbService) {}

  /** The signed-in user and their active workspaces. Only the user's own rows are visible (RLS). */
  @Get("me")
  @AuthOnly()
  @ApiDoc({
    tag: "platform",
    summary: "The signed-in user and their active workspaces",
    responses: { 200: { description: "OK", schema: meSchema }, 401: err("Missing or invalid token") },
  })
  async me(@Req() req: AppRequest) {
    const auth = requireAuth(req);
    return this.db.run({ userId: auth.userId, orgId: null }, async (c) => {
      const user = await c.query<{ id: string; display_name: string }>(
        "select id, display_name from app_user where id = $1",
        [auth.userId],
      );
      const ws = await c.query<{ org_id: string; kind: string; legal_name: string; role_key: string }>(
        `select o.id as org_id, o.kind, o.legal_name, r.key as role_key
           from membership m join organisation o on o.id = m.org_id join role r on r.id = m.role_id
          where m.user_id = $1 and m.status = 'active'
          order by o.legal_name`,
        [auth.userId],
      );
      const u = user.rows[0];
      return {
        user: u ? { id: u.id, displayName: u.display_name } : null,
        activeOrgId: auth.orgId,
        workspaces: ws.rows.map((w) => ({ orgId: w.org_id, kind: w.kind, name: w.legal_name, role: w.role_key })),
      };
    });
  }
}

const orgSchema = z.object({ id: z.string().uuid(), kind: z.string(), name: z.string(), verified: z.boolean() });
const memberListSchema = z.object({
  items: z.array(
    z.object({ id: z.string().uuid(), status: z.string(), role: z.string(), displayName: z.string().nullable(), pendingInvite: z.boolean() }),
  ),
});

@Controller("orgs/:orgId")
@UseGuards(TenantGuard, PermissionGuard)
export class OrgsController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission("org.read")
  @ApiDoc({ tag: "organisations", summary: "The selected organisation", responses: { 200: { description: "OK", schema: orgSchema } } })
  async get(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const row = await this.db.run(t, async (c) => {
      const r = await c.query("select id, kind, legal_name, verified_at from organisation where id = $1", [t.orgId]);
      return r.rows[0] as { id: string; kind: string; legal_name: string; verified_at: Date | null } | undefined;
    });
    if (!row) throw new Error("tenant org not visible under RLS");
    return { id: row.id, kind: row.kind, name: row.legal_name, verified: row.verified_at !== null };
  }

  @Get("members")
  @RequirePermission("member.read")
  @ApiDoc({ tag: "organisations", summary: "Members and pending invites (audited)", responses: { 200: { description: "OK", schema: memberListSchema } } })
  async members(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) => {
      const r = await c.query<{ id: string; status: string; role_key: string; display_name: string | null; invited: boolean }>(
        `select m.id, m.status, r.key as role_key, u.display_name, (m.user_id is null) as invited
           from membership m join role r on r.id = m.role_id left join app_user u on u.id = m.user_id
          where m.org_id = $1
          order by m.created_at, m.id`,
        [t.orgId],
      );
      return r.rows;
    });
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "member.list", resourceType: "organisation",
      resourceId: t.orgId, outcome: "allowed", requestId: t.requestId,
    });
    return {
      items: rows.map((m) => ({ id: m.id, status: m.status, role: m.role_key, displayName: m.display_name, pendingInvite: m.invited })),
    };
  }

  /** Creates an invited membership. Stub: no email is sent in M1. */
  @Post("members")
  @HttpCode(201)
  @RequirePermission("member.invite")
  @ApiDoc({
    tag: "organisations",
    summary: "Invite a member (stub: no email is sent)",
    body: inviteMemberSchema,
    responses: {
      201: { description: "Invite created", schema: z.object({ id: z.string().uuid(), status: z.literal("invited"), emailSent: z.literal(false) }) },
      400: err("invalid_body, or role_not_allowed for this organisation kind"),
      403: err("role_exceeds_inviter: the role holds a permission the inviter lacks (audited)"),
      409: err("already_invited or already_member"),
    },
  })
  async invite(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const parsed = inviteMemberSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({ error: "invalid_body", fields: parsed.error.issues.map((i) => i.path.join(".")) });
    }
    const id = uuidv7();
    let escalation = false;
    try {
      await this.db.run(t, async (c) => {
        // An org's own custom role wins over a built-in role with the same key.
        const role = (
          await c.query<{ id: string; key: string; built_in: boolean; permissions: string[] }>(
            `select r.id, r.key, r.built_in,
                    coalesce(array_agg(rp.permission) filter (where rp.permission is not null), '{}') as permissions
               from role r left join role_permission rp on rp.role_id = r.id
              where r.key = $1 and (r.org_id is null or r.org_id = $2)
              group by r.id
              order by r.org_id nulls last
              limit 1`,
            [parsed.data.roleKey, t.orgId],
          )
        ).rows[0];
        if (!role) throw new BadRequestException({ error: "invalid_body", fields: ["roleKey"] });

        // A built-in role only fits its org kind (no agency_owner inside a company, and the reverse).
        const kind = (await c.query<{ kind: OrgKind }>("select kind from organisation where id = $1", [t.orgId])).rows[0]?.kind;
        const allowedKinds = ROLE_ORG_KINDS[role.key as BuiltInRoleKey];
        if (role.built_in && (!kind || !allowedKinds?.includes(kind))) throw new BadRequestException({ error: "role_not_allowed" });

        // No privilege escalation: the invitee's role may not hold a permission the inviter lacks.
        if (role.permissions.some((p) => !t.permissions.has(p as Permission))) {
          escalation = true;
          throw new ForbiddenException({ error: "role_exceeds_inviter" });
        }

        const member = await c.query(
          "select 1 from membership m join app_user u on u.id = m.user_id where m.org_id = $1 and u.email = $2",
          [t.orgId, parsed.data.email],
        );
        if (member.rowCount) throw new ConflictException({ error: "already_member" });

        await c.query(
          "insert into membership (id, org_id, invited_email, role_id, status) values ($1, $2, $3, $4, 'invited')",
          [id, t.orgId, parsed.data.email, role.id],
        );
      });
    } catch (e) {
      if (escalation) {
        await this.audit.record({
          actorUserId: t.userId, orgId: t.orgId, action: "member.invite", resourceType: "role",
          resourceId: parsed.data.roleKey, outcome: "denied", requestId: t.requestId,
        });
      }
      if ((e as { code?: string }).code === "23505") throw new ConflictException({ error: "already_invited" });
      throw e;
    }
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "member.invite", resourceType: "membership",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return { id, status: "invited", emailSent: false };
  }
}

const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;

/** DEVELOPMENT ONLY. Mounted only when DEV_AUTH_ENABLED=true and NODE_ENV is not production. */
@Controller("dev")
export class DevAuthController {
  constructor(private readonly issuer: DevTokenVerifier) {}

  @Public()
  @Post("token")
  @HttpCode(200)
  @ApiDoc({
    tag: "development",
    summary: "Issue a local development token",
    developmentOnly: true,
    body: devTokenRequestSchema,
    responses: { 200: { description: "Token", schema: z.object({ token: z.string() }) }, 400: err("Invalid body"), 404: err("Not addressed to this machine") },
  })
  async token(@Body() body: unknown, @Headers("host") host?: string) {
    // Loopback names only. The API binds to 127.0.0.1; checking Host as well stops DNS rebinding, where
    // another site re-points its own name at 127.0.0.1 and would otherwise reach this endpoint.
    if (!host || !LOOPBACK_HOST.test(host)) throw new NotFoundException({ error: "not_found" });
    const parsed = devTokenRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException({ error: "invalid_body" });
    return { token: await this.issuer.issue(parsed.data) };
  }
}
