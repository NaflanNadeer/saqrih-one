import { Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { SUPPORT_ACCESS_MINUTES } from "@saqrih/types";
import {
  clientEmployeeSchema,
  documentPageSchema,
  errorResponseSchema,
  platformInviteAdminSchema,
  platformOrgCreateSchema,
  platformOrgSchema,
  platformOrgsQuerySchema,
  platformVerifySchema,
  supportAccessSchema,
  supportRequestCreateSchema,
} from "@saqrih/validation";
import type { PoolClient } from "pg";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { PermissionGuard, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { DOC_SELECT, type DocRow, toDocument } from "../documents/documents.controller";
import { type AppRequest, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";
import { qatarToday } from "../worker/queue";

const err = (description: string) => ({ description, schema: errorResponseSchema });

interface SupportRow {
  id: string;
  target_org_id: string;
  requested_by: string;
  ticket_ref: string;
  reason: string;
  status: "requested" | "approved" | "denied" | "revoked";
  requested_at: Date;
  decided_at: Date | null;
  expires_at: Date | null;
}
const SUPPORT_COLS = "id, target_org_id, requested_by, ticket_ref, reason, status, requested_at, decided_at, expires_at";
const toSupport = (r: SupportRow) => ({
  id: r.id,
  targetOrgId: r.target_org_id,
  requestedBy: r.requested_by,
  ticketRef: r.ticket_ref,
  reason: r.reason,
  status: r.status,
  active: r.status === "approved" && r.expires_at !== null && r.expires_at.getTime() > Date.now(),
  requestedAt: r.requested_at.toISOString(),
  decidedAt: r.decided_at?.toISOString() ?? null,
  expiresAt: r.expires_at?.toISOString() ?? null,
});

/** Platform routes exist only in the Saqrih platform workspace; anywhere else they are a 404. */
async function assertPlatform(c: PoolClient) {
  const ok = (await c.query<{ ok: boolean }>("select app_current_org_is_platform() as ok")).rows[0]?.ok;
  if (!ok) throw new NotFoundException({ error: "not_found" });
}

// ---------------------------------------------------------------------------
// Saqrih platform side
// ---------------------------------------------------------------------------
@Controller("orgs/:orgId/platform")
@UseGuards(TenantGuard, PermissionGuard)
export class PlatformController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Get("orgs")
  @RequirePermission("platform.org.verify")
  @ApiDoc({
    tag: "platform-admin",
    summary: "Customer organisations with their verification state (registration facts only, no content)",
    query: platformOrgsQuerySchema,
    responses: { 200: { description: "OK", schema: z.object({ items: z.array(platformOrgSchema) }) }, 404: err("Not the platform workspace") },
  })
  async orgs(@Req() req: AppRequest, @Query() query: unknown) {
    const t = requireTenant(req);
    const q = parseInput(platformOrgsQuerySchema, query, "invalid_query");
    const rows = await this.db.run(t, async (c) => {
      await assertPlatform(c);
      return (
        await c.query<{ id: string; kind: "company" | "agency"; legal_name: string; cr_no: string | null; verified_at: Date | null; created_at: Date; joined: boolean }>(
          "select * from app_platform_orgs($1)",
          [q.verified === undefined ? null : q.verified === "true"],
        )
      ).rows;
    });
    return { items: rows.map((o) => ({ id: o.id, kind: o.kind, legalName: o.legal_name, crNo: o.cr_no, verified: o.verified_at !== null, createdAt: o.created_at.toISOString(), joined: o.joined })) };
  }

  @Post("orgs")
  @HttpCode(201)
  @RequirePermission("platform.org.verify")
  @ApiDoc({
    tag: "platform-admin",
    summary: "Create a customer organisation (unverified) and invite its first admin by email",
    body: platformOrgCreateSchema,
    responses: { 201: { description: "Created (referral: whether the referral code was accepted)", schema: z.object({ id: z.string().uuid(), referral: z.enum(["linked", "refused"]).optional() }) }, 404: err("Not the platform workspace"), 409: err("cr_in_use") },
  })
  async create(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const b = parseInput(platformOrgCreateSchema, body);
    const id = uuidv7();
    let referral: "linked" | "refused" | undefined;
    await this.db.run(t, async (c) => {
      await assertPlatform(c);
      const r = (await c.query<{ r: string }>("select app_platform_create_org($1, $2, $3, $4, $5, $6) as r", [id, b.kind, b.legalName, b.crNo, uuidv7(), b.adminEmail])).rows[0]!.r;
      if (r !== "queued") throw new ConflictException({ error: r });
      if (b.refCode) referral = (await c.query<{ ok: boolean }>("select app_platform_set_referrer($1, $2) as ok", [id, b.refCode])).rows[0]!.ok ? "linked" : "refused";
    });
    await this.recordBoth(t, id, "platform.org_create");
    return referral ? { id, referral } : { id };
  }

  @Post("orgs/:targetId/invite-admin")
  @HttpCode(204)
  @RequirePermission("platform.org.verify")
  @ApiDoc({
    tag: "platform-admin",
    summary: "Invite an organisation's first admin again, or correct the address. Refused once anyone has joined",
    body: platformInviteAdminSchema,
    responses: { 204: { description: "Queued" }, 404: err("Not found"), 409: err("already_joined or recently_sent") },
  })
  async inviteAdmin(@Req() req: AppRequest, @Param("targetId") targetId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(targetId);
    const b = parseInput(platformInviteAdminSchema, body);
    await this.db.run(t, async (c) => {
      await assertPlatform(c);
      const r = (await c.query<{ r: string }>("select app_platform_invite_admin($1, $2, $3) as r", [id, uuidv7(), b.adminEmail])).rows[0]!.r;
      if (r === "not_found") throw new NotFoundException({ error: r });
      if (r !== "queued") throw new ConflictException({ error: r });
    });
    await this.recordBoth(t, id, "platform.org_invite_admin");
  }

  /** In Saqrih's audit log and the customer's own. */
  private async recordBoth(t: ReturnType<typeof requireTenant>, id: string, action: string) {
    for (const orgId of [t.orgId, id]) {
      await this.audit.record({ actorUserId: t.userId, orgId, action, resourceType: "organisation", resourceId: id, outcome: "allowed", requestId: t.requestId });
    }
  }

  @Post("orgs/:targetId/verify")
  @HttpCode(200)
  @RequirePermission("platform.org.verify")
  @ApiDoc({
    tag: "platform-admin",
    summary: "Verify an organisation, or withdraw verification (an unverified agency's delegations stop at once)",
    body: platformVerifySchema,
    responses: { 200: { description: "OK", schema: z.object({ id: z.string().uuid(), verified: z.boolean() }) }, 404: err("Not found") },
  })
  async verify(@Req() req: AppRequest, @Param("targetId") targetId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(targetId);
    const { verified } = parseInput(platformVerifySchema, body);
    await this.db.run(t, async (c) => {
      await assertPlatform(c);
      const ok = (await c.query<{ ok: boolean }>("select app_platform_set_verified($1, $2) as ok", [id, verified])).rows[0]?.ok;
      if (!ok) throw new NotFoundException({ error: "not_found" });
    });
    await this.recordBoth(t, id, verified ? "platform.org_verify" : "platform.org_unverify");
    return { id, verified };
  }
}

@Controller("orgs/:orgId/support-access")
@UseGuards(TenantGuard, PermissionGuard)
export class SupportAccessController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  private async both(t: { userId: string; orgId: string; requestId: string }, target: string, action: string, id: string) {
    for (const orgId of [t.orgId, target]) {
      await this.audit.record({ actorUserId: t.userId, orgId, action, resourceType: "support_access", resourceId: id, outcome: "allowed", requestId: t.requestId });
    }
  }

  @Post()
  @HttpCode(201)
  @RequirePermission("support.request")
  @ApiDoc({
    tag: "platform-admin",
    summary: "Ask a customer for break-glass access (nothing is visible until the customer's admin approves)",
    body: supportRequestCreateSchema,
    responses: { 201: { description: "Requested", schema: supportAccessSchema }, 404: err("Not the platform workspace, or unknown organisation") },
  })
  async request(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const input = parseInput(supportRequestCreateSchema, body);
    const id = uuidv7();
    const row = await this.db.run(t, async (c) => {
      await assertPlatform(c);
      const exists = await c.query("select 1 from app_platform_orgs(null) where id = $1", [input.targetOrgId]);
      if (!exists.rowCount) throw new NotFoundException({ error: "not_found" });
      return (
        await c.query<SupportRow>(
          `insert into support_access (id, target_org_id, requested_by, ticket_ref, reason) values ($1, $2, $3, $4, $5) returning ${SUPPORT_COLS}`,
          [id, input.targetOrgId, t.userId, input.ticketRef, input.reason],
        )
      ).rows[0] as SupportRow;
    });
    await this.both(t, input.targetOrgId, "support.request", id);
    return toSupport(row);
  }

  @Get()
  @RequirePermission("support.request")
  @ApiDoc({ tag: "platform-admin", summary: "Break-glass requests made by Saqrih staff, newest first", responses: { 200: { description: "OK", schema: z.object({ items: z.array(supportAccessSchema) }) } } })
  async list(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) => {
      await assertPlatform(c);
      return (await c.query<SupportRow>(`select ${SUPPORT_COLS} from support_access order by requested_at desc limit 100`)).rows;
    });
    return { items: rows.map(toSupport) };
  }

  @Post(":accessId/end")
  @HttpCode(200)
  @RequirePermission("support.request")
  @ApiDoc({ tag: "platform-admin", summary: "End your own approved grant early", responses: { 200: { description: "Ended", schema: supportAccessSchema }, 404: err("Not found") } })
  async end(@Req() req: AppRequest, @Param("accessId") accessId: string) {
    const t = requireTenant(req);
    const id = pathId(accessId);
    const row = await this.db.run(t, async (c) => {
      await assertPlatform(c);
      return (
        await c.query<SupportRow>(
          `update support_access set status = 'revoked', revoked_by = $2, revoked_at = now()
            where id = $1 and requested_by = $2 and status = 'approved' returning ${SUPPORT_COLS}`,
          [id, t.userId],
        )
      ).rows[0];
    });
    if (!row) throw new NotFoundException({ error: "not_found" });
    await this.both(t, row.target_org_id, "support.end", id);
    return toSupport(row);
  }

  /** The caller's own approved, unexpired grant, or 404. Re-checked by RLS on every statement. */
  private async grant(t: { userId: string; orgId: string }, accessId: string): Promise<SupportRow> {
    const id = pathId(accessId);
    const row = await this.db.run(t, async (c) => {
      await assertPlatform(c);
      return (
        await c.query<SupportRow>(
          `select ${SUPPORT_COLS} from support_access where id = $1 and requested_by = $2 and status = 'approved' and expires_at > now()`,
          [id, t.userId],
        )
      ).rows[0];
    });
    if (!row) throw new NotFoundException({ error: "not_found" });
    return row;
  }

  @Get(":accessId/employees")
  @RequirePermission("support.request")
  @ApiDoc({
    tag: "platform-admin",
    summary: "Read-only: the customer's employees, basic fields (approved grant only; every read is in the customer's audit log)",
    responses: { 200: { description: "OK", schema: z.object({ items: z.array(clientEmployeeSchema) }) }, 404: err("No approved, unexpired grant of yours") },
  })
  async employees(@Req() req: AppRequest, @Param("accessId") accessId: string) {
    const t = requireTenant(req);
    const g = await this.grant(t, accessId);
    const rows = await this.db.run({ userId: t.userId, orgId: g.target_org_id, delegationId: g.id, readOnly: true }, async (c) =>
      (
        await c.query<{ id: string; staff_no: string; full_name: string; nationality: string | null; job_title: string | null; status: string }>(
          "select id, staff_no, full_name, nationality, job_title, status from employee where org_id = $1 order by lower(staff_no) limit 500",
          [g.target_org_id],
        )
      ).rows,
    );
    await this.both(t, g.target_org_id, "support.employee_list", g.id);
    return { items: rows.map((e) => ({ id: e.id, staffNo: e.staff_no, fullName: e.full_name, nationality: e.nationality, jobTitle: e.job_title, status: e.status })) };
  }

  @Get(":accessId/documents")
  @RequirePermission("support.request")
  @ApiDoc({
    tag: "platform-admin",
    summary: "Read-only: the customer's documents, numbers masked (approved grant only; audited in the customer's log)",
    responses: { 200: { description: "OK", schema: documentPageSchema }, 404: err("No approved, unexpired grant of yours") },
  })
  async documents(@Req() req: AppRequest, @Param("accessId") accessId: string) {
    const t = requireTenant(req);
    const g = await this.grant(t, accessId);
    const today = qatarToday();
    const rows = await this.db.run({ userId: t.userId, orgId: g.target_org_id, delegationId: g.id, readOnly: true }, async (c) =>
      (await c.query<DocRow>(`${DOC_SELECT} where d.org_id = $1 and d.archived_at is null order by coalesce(d.expires_on, '9999-12-31'::date), d.id limit 500`, [g.target_org_id])).rows,
    );
    await this.both(t, g.target_org_id, "support.document_list", g.id);
    return { items: rows.map((r) => toDocument(r, today)), next: null };
  }
}

// ---------------------------------------------------------------------------
// Customer side: the company (or agency) admin decides on Saqrih's requests
// ---------------------------------------------------------------------------
@Controller("orgs/:orgId/support-requests")
@UseGuards(TenantGuard, PermissionGuard)
export class SupportRequestsController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission("support.approve")
  @ApiDoc({ tag: "platform-admin", summary: "Saqrih support's requests to access this organisation", responses: { 200: { description: "OK", schema: z.object({ items: z.array(supportAccessSchema) }) } } })
  async list(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) =>
      (await c.query<SupportRow>(`select ${SUPPORT_COLS} from support_access where target_org_id = $1 order by requested_at desc limit 100`, [t.orgId])).rows,
    );
    return { items: rows.map(toSupport) };
  }

  private async decide(req: AppRequest, accessId: string, action: "approve" | "deny" | "revoke") {
    const t = requireTenant(req);
    const id = pathId(accessId);
    const row = await this.db.run(t, async (c) => {
      const cur = (await c.query<SupportRow>(`select ${SUPPORT_COLS} from support_access where id = $1 and target_org_id = $2 for update`, [id, t.orgId])).rows[0];
      if (!cur) throw new NotFoundException({ error: "not_found" });
      const sql = {
        approve: [`status = 'approved', decided_by = $3, decided_at = now(), expires_at = now() + interval '${SUPPORT_ACCESS_MINUTES} minutes'`, "requested"],
        deny: ["status = 'denied', decided_by = $3, decided_at = now()", "requested"],
        revoke: ["status = 'revoked', revoked_by = $3, revoked_at = now()", "approved"],
      }[action];
      if (cur.status !== sql[1]) throw new ConflictException({ error: "invalid_state", status: cur.status });
      return (await c.query<SupportRow>(`update support_access set ${sql[0]} where id = $1 and target_org_id = $2 returning ${SUPPORT_COLS}`, [id, t.orgId, t.userId])).rows[0] as SupportRow;
    });
    // Audit in the customer's log and in the platform's (the requester's workspace is the platform org).
    const platformOrg = await this.db.run(t, async (c) => (await c.query<{ id: string | null }>("select app_platform_org_id() as id")).rows[0]?.id ?? null);
    for (const orgId of [t.orgId, ...(platformOrg ? [platformOrg] : [])]) {
      await this.audit.record({ actorUserId: t.userId, orgId, action: `support.${action}`, resourceType: "support_access", resourceId: id, outcome: "allowed", requestId: t.requestId });
    }
    return toSupport(row);
  }

  @Post(":accessId/approve")
  @HttpCode(200)
  @RequirePermission("support.approve")
  @ApiDoc({
    tag: "platform-admin",
    summary: `Approve: read-only access for ${SUPPORT_ACCESS_MINUTES} minutes, every read recorded in this organisation's audit log`,
    responses: { 200: { description: "Approved", schema: supportAccessSchema }, 404: err("Not found"), 409: err("invalid_state") },
  })
  approve(@Req() req: AppRequest, @Param("accessId") accessId: string) {
    return this.decide(req, accessId, "approve");
  }

  @Post(":accessId/deny")
  @HttpCode(200)
  @RequirePermission("support.approve")
  @ApiDoc({ tag: "platform-admin", summary: "Deny a support request", responses: { 200: { description: "Denied", schema: supportAccessSchema }, 404: err("Not found"), 409: err("invalid_state") } })
  deny(@Req() req: AppRequest, @Param("accessId") accessId: string) {
    return this.decide(req, accessId, "deny");
  }

  @Post(":accessId/revoke")
  @HttpCode(200)
  @RequirePermission("support.approve")
  @ApiDoc({ tag: "platform-admin", summary: "End an approved grant now", responses: { 200: { description: "Revoked", schema: supportAccessSchema }, 404: err("Not found"), 409: err("invalid_state") } })
  revoke(@Req() req: AppRequest, @Param("accessId") accessId: string) {
    return this.decide(req, accessId, "revoke");
  }
}
