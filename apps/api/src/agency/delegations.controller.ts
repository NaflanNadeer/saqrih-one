import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import type { DelegationScope } from "@saqrih/types";
import {
  clientEmployeeSchema,
  delegationCreateSchema,
  delegationSchema,
  documentListQuerySchema,
  documentPageSchema,
  errorResponseSchema,
  pageQuerySchema,
} from "@saqrih/validation";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { DelegationGuard, RequireScope } from "../auth/delegation.guard";
import { PermissionGuard, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { DOC_SELECT, type DocRow, toDocument } from "../documents/documents.controller";
import { type AppRequest, requireDelegation, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";
import { qatarToday } from "../worker/queue";

const err = (description: string) => ({ description, schema: errorResponseSchema });

interface DelegationRow {
  id: string;
  agency_org_id: string;
  client_org_id: string;
  scopes: DelegationScope[];
  granted_at: Date;
  expires_at: Date | null;
  revoked_at: Date | null;
  agency_name: string | null;
  client_name: string | null;
  agency_verified: boolean | null;
}

const DELEGATION_SELECT = `select d.id, d.agency_org_id, d.client_org_id, d.scopes, d.granted_at, d.expires_at, d.revoked_at,
       p.agency_name, p.client_name, p.agency_verified
  from delegation d left join app_delegation_parties() p on p.delegation_id = d.id`;

function toDelegation(r: DelegationRow) {
  // Same rule as every access check: not revoked, not expired, and the agency still verified.
  const active = r.revoked_at === null && (r.expires_at === null || r.expires_at.getTime() > Date.now()) && r.agency_verified === true;
  return {
    id: r.id,
    agencyOrgId: r.agency_org_id,
    agencyName: r.agency_name,
    clientOrgId: r.client_org_id,
    clientName: r.client_name,
    scopes: r.scopes,
    grantedAt: r.granted_at.toISOString(),
    expiresAt: r.expires_at?.toISOString() ?? null,
    revokedAt: r.revoked_at?.toISOString() ?? null,
    active,
  };
}

const encode = (v: string) => Buffer.from(v, "utf8").toString("base64url");
const decode = (v: string) => Buffer.from(v, "base64url").toString("utf8");

/** Company side: which agencies may act for this company, with which scopes. */
@Controller("orgs/:orgId/delegations")
@UseGuards(TenantGuard, PermissionGuard)
export class DelegationsController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission("delegation.manage")
  @ApiDoc({ tag: "agency", summary: "Delegations this company has granted (active and past)", responses: { 200: { description: "OK", schema: z.object({ items: z.array(delegationSchema) }) } } })
  async list(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) =>
      (await c.query<DelegationRow>(`${DELEGATION_SELECT} where d.client_org_id = $1 order by d.granted_at desc`, [t.orgId])).rows,
    );
    return { items: rows.map(toDelegation) };
  }

  @Post()
  @HttpCode(201)
  @RequirePermission("delegation.manage")
  @ApiDoc({
    tag: "agency",
    summary: "Grant a verified agency access to this company, limited to the given scopes (audited)",
    description:
      "Scopes: employee.basic (names, staff numbers, job titles; no contact details), documents (document records, masked numbers), " +
      "renewals (renewal cases and the documents they renew), payroll (no payroll data exists yet). Only one active delegation per agency.",
    body: delegationCreateSchema,
    responses: {
      201: { description: "Granted", schema: delegationSchema },
      400: err("invalid_body or not_an_agency (unknown, unverified, or not an agency)"),
      409: err("already_delegated: revoke the active delegation first"),
    },
  })
  async grant(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const input = parseInput(delegationCreateSchema, body);
    if (input.expiresAt && Date.parse(input.expiresAt) <= Date.now()) throw new BadRequestException({ error: "invalid_body", fields: ["expiresAt"] });
    const id = uuidv7();
    const row = await this.db
      .run(t, async (c) => {
        const kind = (await c.query<{ kind: string }>("select kind from organisation where id = $1", [t.orgId])).rows[0]?.kind;
        if (kind !== "company") throw new BadRequestException({ error: "not_a_company" });
        const ok = (await c.query<{ ok: boolean }>("select app_is_verified_agency($1) as ok", [input.agencyOrgId])).rows[0]?.ok;
        if (!ok) throw new BadRequestException({ error: "not_an_agency" });
        await c.query(
          "insert into delegation (id, agency_org_id, client_org_id, scopes, granted_by, expires_at) values ($1, $2, $3, $4, $5, $6)",
          [id, input.agencyOrgId, t.orgId, input.scopes, t.userId, input.expiresAt ?? null],
        );
        return (await c.query<DelegationRow>(`${DELEGATION_SELECT} where d.id = $1`, [id])).rows[0] as DelegationRow;
      })
      .catch((e: { code?: string }) => {
        if (e.code === "23505") throw new ConflictException({ error: "already_delegated" });
        throw e;
      });
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "delegation.grant", resourceType: "delegation",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return toDelegation(row);
  }

  @Post(":delegationId/revoke")
  @HttpCode(200)
  @RequirePermission("delegation.manage")
  @ApiDoc({
    tag: "agency",
    summary: "Revoke a delegation; the agency loses access on its next request, and its open cases for this company are cancelled (audited)",
    responses: { 200: { description: "Revoked", schema: delegationSchema }, 404: err("Not found"), 409: err("already_revoked") },
  })
  async revoke(@Req() req: AppRequest, @Param("delegationId") delegationId: string) {
    const t = requireTenant(req);
    const id = pathId(delegationId);
    const row = await this.db.run(t, async (c) => {
      const cur = (
        await c.query<{ revoked_at: Date | null; agency_org_id: string }>("select revoked_at, agency_org_id from delegation where id = $1 and client_org_id = $2 for update", [id, t.orgId])
      ).rows[0];
      if (!cur) throw new NotFoundException({ error: "not_found" });
      if (cur.revoked_at) throw new ConflictException({ error: "already_revoked" });
      await c.query("update delegation set revoked_at = now(), revoked_by = $3 where id = $1 and client_org_id = $2", [id, t.orgId, t.userId]);
      // The agency's open cases for this client would otherwise be orphaned: cancel them (the client is
      // allowed to now, migration 0007), withdraw their open quotes, and record why on each timeline.
      const closed = await c.query<{ id: string; status: string }>(
        `update service_case s set status = 'cancelled', closed_at = now(), version = s.version + 1, updated_at = now(), updated_by = $3
           from (select id, status as old from service_case where org_id = $1 and agency_org_id = $2 and closed_at is null for update) o
          where s.id = o.id returning s.id, o.old as status`,
        [t.orgId, cur.agency_org_id, t.userId],
      );
      for (const k of closed.rows) {
        await c.query("update case_quote set status = 'withdrawn', decided_at = now(), decided_by = $2 where case_id = $1 and status = 'sent'", [k.id, t.userId]);
        await c.query(
          "insert into case_event (org_id, case_id, actor_user_id, actor_org_id, kind, visibility, payload) values ($1, $2, $3, $1, 'status', 'shared', $4)",
          [t.orgId, k.id, t.userId, JSON.stringify({ from: k.status, to: "cancelled", reason: "delegation_revoked" })],
        );
      }
      return (await c.query<DelegationRow>(`${DELEGATION_SELECT} where d.id = $1`, [id])).rows[0] as DelegationRow;
    });
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "delegation.revoke", resourceType: "delegation",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return toDelegation(row);
  }
}

/** Agency side: the client companies this agency may act for, and their data within the granted scopes. */
@Controller("orgs/:orgId/clients")
@UseGuards(TenantGuard, PermissionGuard, DelegationGuard)
export class ClientsController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  /** Every agency read of client data is recorded in the CLIENT's audit log, so the company can see it. */
  private recordForClient(req: AppRequest, action: string) {
    const t = requireTenant(req);
    const d = requireDelegation(req);
    return this.audit.record({
      actorUserId: t.userId, orgId: d.clientOrgId, action, resourceType: "delegation",
      resourceId: d.id, outcome: "allowed", requestId: t.requestId,
    });
  }

  @Get(":clientId/employees")
  @RequirePermission("client.read")
  @RequireScope("employee.basic")
  @ApiDoc({
    tag: "agency",
    summary: "A client's employees, basic fields only (scope employee.basic; recorded in the client's audit log)",
    query: pageQuerySchema,
    responses: {
      200: { description: "OK", schema: z.object({ items: z.array(clientEmployeeSchema), next: z.string().nullable() }) },
      403: err("scope_not_granted"),
      404: err("No active delegation from this client"),
    },
  })
  async employees(@Req() req: AppRequest, @Query() query: unknown) {
    const t = requireTenant(req);
    const d = requireDelegation(req);
    const q = parseInput(pageQuerySchema, query, "invalid_query");
    const rows = await this.db.run({ userId: t.userId, orgId: d.clientOrgId, delegationId: d.id }, async (c) =>
      (
        await c.query<{ id: string; staff_no: string; full_name: string; nationality: string | null; job_title: string | null; status: string }>(
          `select id, staff_no, full_name, nationality, job_title, status from employee
            where org_id = $1 ${q.after ? "and lower(staff_no) > $3" : ""}
            order by lower(staff_no) limit $2`,
          q.after ? [d.clientOrgId, q.limit + 1, decode(q.after)] : [d.clientOrgId, q.limit + 1],
        )
      ).rows,
    );
    await this.recordForClient(req, "client.employee_list");
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((e) => ({ id: e.id, staffNo: e.staff_no, fullName: e.full_name, nationality: e.nationality, jobTitle: e.job_title, status: e.status })),
      next: rows.length > q.limit && last ? encode(last.staff_no.toLowerCase()) : null,
    };
  }

  @Get(":clientId/documents")
  @RequirePermission("client.read")
  @RequireScope("documents", "renewals")
  @ApiDoc({
    tag: "agency",
    summary: "A client's documents, numbers masked (scope documents or renewals; recorded in the client's audit log)",
    description: "Employee names appear only if employee.basic is also granted. Full numbers and files are not available to agencies in M4.",
    query: documentListQuerySchema,
    responses: { 200: { description: "OK", schema: documentPageSchema }, 403: err("scope_not_granted"), 404: err("No active delegation from this client") },
  })
  async documents(@Req() req: AppRequest, @Query() query: unknown) {
    const t = requireTenant(req);
    const d = requireDelegation(req);
    const q = parseInput(documentListQuerySchema, query, "invalid_query");
    const today = qatarToday();
    const where = ["d.org_id = $1", "d.archived_at is null"];
    const params: unknown[] = [d.clientOrgId];
    const p = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    if (q.employeeId) where.push(`d.employee_id = ${p(q.employeeId)}`);
    if (q.typeId) where.push(`d.type_id = ${p(q.typeId)}`);
    if (q.expiry === "expired") where.push(`d.expires_on < ${p(today)}::date`);
    if (q.expiry === "due") where.push(`d.expires_on between ${p(today)}::date and ${p(today)}::date + 30`);
    if (q.expiry === "valid") where.push(`d.expires_on > ${p(today)}::date + 30`);
    if (q.after) {
      const [day, id] = decode(q.after).split("|");
      if (!day || !id || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^[0-9a-f-]{36}$/.test(id)) throw new BadRequestException({ error: "invalid_query", fields: ["after"] });
      where.push(`(coalesce(d.expires_on, '9999-12-31'::date), d.id) > (${p(day)}::date, ${p(id)}::uuid)`);
    }
    const rows = await this.db.run({ userId: t.userId, orgId: d.clientOrgId, delegationId: d.id }, async (c) =>
      (await c.query<DocRow>(`${DOC_SELECT} where ${where.join(" and ")} order by coalesce(d.expires_on, '9999-12-31'::date), d.id limit ${p(q.limit + 1)}`, params)).rows,
    );
    await this.recordForClient(req, "client.document_list");
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => toDocument(r, today)),
      next: rows.length > q.limit && last ? encode(`${last.expires_on ?? "9999-12-31"}|${last.id}`) : null,
    };
  }
}

/** Agency side, no particular client: the list of clients. Kept apart because it needs no delegation. */
@Controller("orgs/:orgId/clients")
@UseGuards(TenantGuard, PermissionGuard)
export class ClientListController {
  constructor(private readonly db: DbService) {}

  @Get()
  @RequirePermission("client.read")
  @ApiDoc({ tag: "agency", summary: "Client companies with an active delegation to this agency", responses: { 200: { description: "OK", schema: z.object({ items: z.array(delegationSchema) }) } } })
  async list(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) =>
      (
        await c.query<DelegationRow>(
          `${DELEGATION_SELECT} where d.agency_org_id = $1 and d.revoked_at is null and (d.expires_at is null or d.expires_at > now())
           order by p.client_name`,
          [t.orgId],
        )
      ).rows,
    );
    return { items: rows.map(toDelegation) };
  }
}
