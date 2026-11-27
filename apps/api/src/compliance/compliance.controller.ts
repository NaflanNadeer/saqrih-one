import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Patch, Post, Query, Req, Res, UseGuards } from "@nestjs/common";
import { toCsv } from "@saqrih/spreadsheet";
import {
  calendarQuerySchema,
  calendarSchema,
  errorResponseSchema,
  reportQuerySchema,
  reportSchema,
  requirementCreateSchema,
  requirementPatchSchema,
  requirementSchema,
} from "@saqrih/validation";
import type { Response } from "express";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { PermissionGuard, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";
import { daysBetween, qatarToday } from "../worker/queue";

const err = (description: string) => ({ description, schema: errorResponseSchema });
const REPORT_CAP = 5_000;

interface ReportRow {
  document_id: string | null;
  code: string;
  name: string;
  subject: "employee" | "organisation";
  employee_id: string | null;
  staff_no: string | null;
  full_name: string | null;
  expires_on: string | null;
}

/**
 * The latest non-archived, dated document per (subject, type). Reports judge compliance on this one, so
 * an expired QID that has since been replaced by a newer record is not "overdue". Employees who have
 * left are excluded.
 */
const LATEST = `with latest as (
  select distinct on (coalesce(d.employee_id, d.org_id), d.type_id) d.id, d.type_id, d.employee_id, d.expires_on
    from document d
   where d.org_id = $1 and d.archived_at is null and d.expires_on is not null
   order by coalesce(d.employee_id, d.org_id), d.type_id, d.expires_on desc
)
select l.id as document_id, t.code, t.name, t.subject, l.employee_id, e.staff_no, e.full_name, l.expires_on::text as expires_on
  from latest l
  join document_type t on t.id = l.type_id
  left join employee e on e.id = l.employee_id and e.org_id = $1
 where (l.employee_id is null or e.status <> 'left')`;

const MISSING = `select null::uuid as document_id, t.code, t.name, t.subject, e.id as employee_id, e.staff_no, e.full_name, null::text as expires_on
  from document_requirement r
  join document_type t on t.id = r.type_id and t.subject = 'employee'
  join employee e on e.org_id = r.org_id and e.status = 'active'
 where r.org_id = $1 and r.active
   and not exists (select 1 from document d where d.org_id = $1 and d.type_id = r.type_id and d.employee_id = e.id and d.archived_at is null)
union all
select null::uuid, t.code, t.name, t.subject, null::uuid, null, null, null
  from document_requirement r
  join document_type t on t.id = r.type_id and t.subject = 'organisation'
 where r.org_id = $1 and r.active
   and not exists (select 1 from document d where d.org_id = $1 and d.type_id = r.type_id and d.employee_id is null and d.archived_at is null)`;

@Controller("orgs/:orgId")
@UseGuards(TenantGuard, PermissionGuard)
export class ComplianceController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  // -------------------------------------------------------------------------
  // Required documents
  // -------------------------------------------------------------------------
  @Get("document-requirements")
  @RequirePermission("report.read")
  @ApiDoc({ tag: "compliance", summary: "Document types this company requires (none by default)", responses: { 200: { description: "OK", schema: z.object({ items: z.array(requirementSchema) }) } } })
  async requirements(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) =>
      (
        await c.query<{ id: string; type_id: string; code: string; name: string; subject: "employee" | "organisation"; active: boolean }>(
          "select r.id, r.type_id, t.code, t.name, t.subject, r.active from document_requirement r join document_type t on t.id = r.type_id where r.org_id = $1 order by t.subject, t.name",
          [t.orgId],
        )
      ).rows,
    );
    return { items: rows.map((r) => ({ id: r.id, typeId: r.type_id, typeCode: r.code, typeName: r.name, subject: r.subject, active: r.active })) };
  }

  @Post("document-requirements")
  @HttpCode(201)
  @RequirePermission("compliance.manage")
  @ApiDoc({
    tag: "compliance",
    summary: "Require a document type (employee types apply to every active employee; organisation types to the company)",
    body: requirementCreateSchema,
    responses: { 201: { description: "Created", schema: requirementSchema }, 400: err("Unknown document type"), 409: err("already_required") },
  })
  async addRequirement(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const { typeId } = parseInput(requirementCreateSchema, body);
    const row = await this.db
      .run(t, async (c) =>
        (
          await c.query<{ id: string; code: string; name: string; subject: "employee" | "organisation" }>(
            `with ins as (insert into document_requirement (org_id, type_id, created_by, updated_by) values ($1, $2, $3, $3) returning id, type_id)
             select ins.id, t.code, t.name, t.subject from ins join document_type t on t.id = ins.type_id`,
            [t.orgId, typeId, t.userId],
          )
        ).rows[0],
      )
      .catch((e: { code?: string }) => {
        if (e.code === "23505") throw new ConflictException({ error: "already_required" });
        // Unknown type (FK) or a type of another org (RLS check): reported the same way.
        if (e.code === "23503" || e.code === "42501") throw new BadRequestException({ error: "invalid_body", fields: ["typeId"] });
        throw e;
      });
    if (!row) throw new BadRequestException({ error: "invalid_body", fields: ["typeId"] });
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: "compliance.requirement_add", resourceType: "document_requirement", resourceId: row.id, outcome: "allowed", requestId: t.requestId });
    return { id: row.id, typeId, typeCode: row.code, typeName: row.name, subject: row.subject, active: true };
  }

  @Patch("document-requirements/:requirementId")
  @RequirePermission("compliance.manage")
  @ApiDoc({ tag: "compliance", summary: "Switch a requirement on or off", body: requirementPatchSchema, responses: { 200: { description: "OK", schema: requirementSchema }, 404: err("Not found") } })
  async setRequirement(@Req() req: AppRequest, @Param("requirementId") requirementId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(requirementId);
    const { active } = parseInput(requirementPatchSchema, body);
    const row = await this.db.run(t, async (c) =>
      (
        await c.query<{ id: string; type_id: string; code: string; name: string; subject: "employee" | "organisation"; active: boolean }>(
          `with u as (update document_requirement set active = $3, updated_by = $4, updated_at = now() where org_id = $1 and id = $2 returning id, type_id, active)
           select u.id, u.type_id, t.code, t.name, t.subject, u.active from u join document_type t on t.id = u.type_id`,
          [t.orgId, id, active, t.userId],
        )
      ).rows[0],
    );
    if (!row) throw new NotFoundException({ error: "not_found" });
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: "compliance.requirement_set", resourceType: "document_requirement", resourceId: id, outcome: "allowed", requestId: t.requestId });
    return { id: row.id, typeId: row.type_id, typeCode: row.code, typeName: row.name, subject: row.subject, active: row.active };
  }

  // -------------------------------------------------------------------------
  // Reports
  // -------------------------------------------------------------------------
  private async report(req: AppRequest, res: Response, query: unknown, kind: "expiring" | "overdue" | "missing") {
    const t = requireTenant(req);
    const q = parseInput(reportQuerySchema, query, "invalid_query");
    const today = qatarToday();
    const sql =
      kind === "missing"
        ? `${MISSING} order by 2, 6 nulls first limit ${REPORT_CAP}`
        : kind === "overdue"
          ? `${LATEST} and l.expires_on < $2::date order by l.expires_on, t.code, e.staff_no limit ${REPORT_CAP}`
          : `${LATEST} and l.expires_on between $2::date and $2::date + $3::int order by l.expires_on, t.code, e.staff_no limit ${REPORT_CAP}`;
    const params = kind === "missing" ? [t.orgId] : kind === "overdue" ? [t.orgId, today] : [t.orgId, today, q.withinDays];
    const rows = await this.db.run(t, async (c) => (await c.query<ReportRow>(sql, params)).rows);
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: q.format === "csv" ? "report.export" : "report.view",
      resourceType: "report", resourceId: kind, outcome: "allowed", requestId: t.requestId,
    });
    const items = rows.map((r) => ({
      typeCode: r.code,
      typeName: r.name,
      subject: r.subject,
      employeeId: r.employee_id,
      staffNo: r.staff_no,
      employeeName: r.full_name,
      documentId: r.document_id,
      expiresOn: r.expires_on,
      daysLeft: r.expires_on ? daysBetween(today, r.expires_on) : null,
    }));
    if (q.format === "csv") {
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${kind}-documents-${today}.csv"`);
      return toCsv(
        ["Document type", "Subject", "Staff No", "Employee", "Expires On", "Days Left"],
        items.map((i) => [i.typeName, i.subject, i.staffNo, i.employeeName, i.expiresOn, i.daysLeft]),
      );
    }
    return { report: kind, today, count: items.length, items };
  }

  @Get("reports/expiring")
  @RequirePermission("report.read")
  @ApiDoc({
    tag: "compliance",
    summary: "Documents expiring within withinDays (default 30), judged on each employee's latest document of each type",
    query: reportQuerySchema,
    responses: { 200: { description: "JSON, or CSV with format=csv (formula-safe; audited as an export)", schema: reportSchema } },
  })
  expiring(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response, @Query() query: unknown) {
    return this.report(req, res, query, "expiring");
  }

  @Get("reports/overdue")
  @RequirePermission("report.read")
  @ApiDoc({
    tag: "compliance",
    summary: "Expired documents not yet replaced by a newer record; employees who have left are excluded",
    query: reportQuerySchema,
    responses: { 200: { description: "JSON or CSV", schema: reportSchema } },
  })
  overdue(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response, @Query() query: unknown) {
    return this.report(req, res, query, "overdue");
  }

  @Get("reports/missing")
  @RequirePermission("report.read")
  @ApiDoc({
    tag: "compliance",
    summary: "Required documents with no record at all (see document-requirements)",
    query: reportQuerySchema,
    responses: { 200: { description: "JSON or CSV", schema: reportSchema } },
  })
  missing(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response, @Query() query: unknown) {
    return this.report(req, res, query, "missing");
  }

  // -------------------------------------------------------------------------
  // Calendar
  // -------------------------------------------------------------------------
  @Get("calendar")
  @RequirePermission("document.read")
  @ApiDoc({
    tag: "compliance",
    summary: "Compliance calendar: document expiries and (with case.read) case due dates between from and to (at most 92 days)",
    query: calendarQuerySchema,
    responses: { 200: { description: "OK", schema: calendarSchema }, 400: err("invalid_query") },
  })
  async calendar(@Req() req: AppRequest, @Query() query: unknown) {
    const t = requireTenant(req);
    const q = parseInput(calendarQuerySchema, query, "invalid_query");
    const withCases = t.permissions.has("case.read");
    const rows = await this.db.run(t, async (c) => {
      const docs = (
        await c.query<{ date: string; id: string; name: string; full_name: string | null }>(
          `select d.expires_on::text as date, d.id, t.name, e.full_name
             from document d join document_type t on t.id = d.type_id
             left join employee e on e.id = d.employee_id and e.org_id = d.org_id
            where d.org_id = $1 and d.archived_at is null and d.expires_on between $2::date and $3::date`,
          [t.orgId, q.from, q.to],
        )
      ).rows.map((r) => ({ date: r.date, kind: "document_expiry" as const, documentId: r.id, caseId: null, title: `${r.name} expires`, employeeName: r.full_name }));
      const cases = withCases
        ? (
            await c.query<{ date: string; id: string; ref_no: string; title: string }>(
              "select due_on::text as date, id, ref_no, title from service_case where closed_at is null and due_on between $1::date and $2::date",
              [q.from, q.to],
            )
          ).rows.map((r) => ({ date: r.date, kind: "case_due" as const, documentId: null, caseId: r.id, title: `${r.ref_no} ${r.title}`, employeeName: null }))
        : [];
      return [...docs, ...cases];
    });
    rows.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title));
    return { items: rows };
  }
}
