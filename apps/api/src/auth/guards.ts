import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  SetMetadata,
  UnauthorizedException,
} from "@nestjs/common";
import { MfaPolicy } from "./mfa-policy";
import { Reflector } from "@nestjs/core";
import { PERMISSION_FEATURE, type Permission } from "@saqrih/types";
import { uuidSchema } from "@saqrih/validation";
import { AuditService } from "../audit/audit.service";
import { DbService } from "../db/db.service";
import type { AppRequest } from "../http/request";
import { TokenVerifier } from "./token";

export const IS_PUBLIC = "saqrih:isPublic";
export const Public = () => SetMetadata(IS_PUBLIC, true);

/**
 * Marks a route that needs a signed-in user but no tenant (e.g. /me). The route-inventory test
 * requires every non-public route outside /orgs/:orgId to carry this, so "no tenant check" is always
 * a deliberate, reviewable choice rather than an omission.
 */
export const AUTH_ONLY = "saqrih:authOnly";
export const AuthOnly = () => SetMetadata(AUTH_ONLY, true);

export const REQUIRED_PERMISSION = "saqrih:permission";
export const RequirePermission = (p: Permission) => SetMetadata(REQUIRED_PERMISSION, p);

/** 1) Every non-public route needs a valid bearer token. Applied globally. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly verifier: TokenVerifier,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const header = req.headers.authorization ?? "";
    const match = /^Bearer ([A-Za-z0-9._-]+)$/.exec(header);
    if (!match?.[1]) throw new UnauthorizedException({ error: "unauthenticated" });
    try {
      req.auth = await this.verifier.verify(match[1]);
    } catch {
      throw new UnauthorizedException({ error: "unauthenticated" });
    }
    return true;
  }
}

export interface ActiveMembership {
  role_key: string;
  mfa_required: boolean;
  permissions: string[];
  features: string[];
  maintenance: boolean;
  kind: string;
}

/** The caller's ACTIVE membership in `orgId` with its permissions, or undefined. Checked live, never cached. */
export async function loadMembership(db: DbService, userId: string, orgId: string): Promise<ActiveMembership | undefined> {
  return db.run({ userId, orgId }, async (c) => {
    const r = await c.query<ActiveMembership>(
      `select r.key as role_key, m.mfa_required,
              coalesce(array_agg(rp.permission) filter (where rp.permission is not null), '{}') as permissions,
              app_org_features($1) as features, app_maintenance() as maintenance, (select kind from organisation where id = $1) as kind
         from membership m
         join role r on r.id = m.role_id
         left join role_permission rp on rp.role_id = r.id
        where m.org_id = $1 and m.user_id = $2 and m.status = 'active'
        group by r.key, m.mfa_required`,
      [orgId, userId],
    );
    return r.rows[0];
  });
}

/**
 * 2) Routes under /orgs/:orgId. The org in the path must be the workspace selected in the token AND
 * the user must hold an active membership there. Anything else is a 404, so other tenants' ids are
 * indistinguishable from ids that do not exist (threat T1).
 */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly mfa: MfaPolicy,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const auth = req.auth;
    if (!auth) throw new UnauthorizedException({ error: "unauthenticated" });
    const orgId = String(req.params.orgId ?? "");

    const deny = async () => {
      await this.audit.record({
        actorUserId: auth.userId,
        orgId: null,
        action: "tenant.access",
        resourceType: "organisation",
        resourceId: uuidSchema.safeParse(orgId).success ? orgId : "invalid",
        outcome: "denied",
        requestId: req.requestId,
      });
      return new NotFoundException({ error: "not_found" });
    };

    if (!uuidSchema.safeParse(orgId).success || auth.orgId !== orgId) throw await deny();

    const row = await loadMembership(this.db, auth.userId, orgId);
    if (!row) throw await deny();
    if (this.mfa.enforced && row.mfa_required && !auth.mfa) throw new UnauthorizedException({ error: "mfa_required" });
    // Maintenance: customers wait; Saqrih staff keep working (to end it).
    if (row.maintenance && row.kind !== "platform") throw new ServiceUnavailableException({ error: "maintenance" });

    const features = new Set(row.features);
    const all = row.permissions as Permission[];
    const blocked = all.filter((p) => PERMISSION_FEATURE[p] && !features.has(PERMISSION_FEATURE[p] as string));
    req.tenant = {
      userId: auth.userId,
      orgId,
      roleKey: row.role_key,
      permissions: new Set(all.filter((p) => !blocked.includes(p))),
      blocked: new Set(blocked),
      requestId: req.requestId,
    };
    return true;
  }
}

/** 3) Permission check for the handler. Missing permission → 403, and the attempt is audited. */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const needed = this.reflector.get<Permission | undefined>(REQUIRED_PERMISSION, ctx.getHandler());
    if (!needed) throw new Error("route behind PermissionGuard has no @RequirePermission");
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const t = req.tenant;
    if (!t) throw new Error("PermissionGuard must run after TenantGuard");
    if (t.permissions.has(needed)) return true;
    await this.audit.record({
      actorUserId: t.userId,
      orgId: t.orgId,
      action: needed,
      resourceType: "organisation",
      resourceId: t.orgId,
      outcome: "denied",
      requestId: req.requestId,
    });
    if (t.blocked?.has(needed)) throw new ForbiddenException({ error: "plan_feature", feature: PERMISSION_FEATURE[needed] });
    throw new ForbiddenException({ error: "forbidden", permission: needed });
  }
}
