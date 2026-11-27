import { CanActivate, ExecutionContext, ForbiddenException, Injectable, NotFoundException, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { DelegationScope } from "@saqrih/types";
import { uuidSchema } from "@saqrih/validation";
import { AuditService } from "../audit/audit.service";
import { DbService } from "../db/db.service";
import type { AppRequest } from "../http/request";

export const REQUIRED_SCOPE = "saqrih:delegationScope";
/** The route needs an active delegation granting at least one of these scopes. */
export const RequireScope = (...scopes: DelegationScope[]) => SetMetadata(REQUIRED_SCOPE, scopes);

export interface ActiveDelegation {
  id: string;
  clientOrgId: string;
  scopes: DelegationScope[];
}

/**
 * 4) Agency routes on a client: /orgs/:orgId/clients/:clientId/… Runs after TenantGuard (the caller
 * is an active member of the agency) and PermissionGuard. The delegation is loaded LIVE on every
 * request, so revocation or expiry takes effect on the next request with no cache to flush.
 * No delegation → 404 (audited in the agency's log); delegation without the scope → 403.
 * Data access then runs in a delegated session, where RLS re-checks the same delegation (migration 0006).
 */
@Injectable()
export class DelegationGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const scopes = this.reflector.get<DelegationScope[] | undefined>(REQUIRED_SCOPE, ctx.getHandler());
    if (!scopes?.length) throw new Error("route behind DelegationGuard has no @RequireScope");
    const req = ctx.switchToHttp().getRequest<AppRequest>();
    const t = req.tenant;
    if (!t) throw new Error("DelegationGuard must run after TenantGuard");
    const clientId = String(req.params.clientId ?? "");
    const row = uuidSchema.safeParse(clientId).success
      ? await this.db.run(t, async (c) =>
          (
            await c.query<{ id: string; scopes: DelegationScope[] }>(
              // Same rule as RLS (migration 0008): an unverified agency has no active delegations.
              `select d.id, d.scopes from delegation d
                where d.agency_org_id = $1 and d.client_org_id = $2 and d.revoked_at is null
                  and (d.expires_at is null or d.expires_at > now())
                  and exists (select 1 from organisation a where a.id = d.agency_org_id and a.verified_at is not null)`,
              [t.orgId, clientId],
            )
          ).rows[0],
        )
      : undefined;
    if (!row) {
      await this.audit.record({
        actorUserId: t.userId, orgId: t.orgId, action: "client.access", resourceType: "organisation",
        resourceId: uuidSchema.safeParse(clientId).success ? clientId : "invalid", outcome: "denied", requestId: t.requestId,
      });
      throw new NotFoundException({ error: "not_found" });
    }
    if (!scopes.some((s) => row.scopes.includes(s))) throw new ForbiddenException({ error: "scope_not_granted", scopes });
    req.delegation = { id: row.id, clientOrgId: clientId, scopes: row.scopes };
    return true;
  }
}
