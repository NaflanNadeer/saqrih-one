import { Controller, ForbiddenException, Get, NotFoundException, Param, Query, Req, Res, UseGuards } from "@nestjs/common";
import type { Permission } from "@saqrih/types";
import { toCsv } from "@saqrih/spreadsheet";
import { attendanceMonthSchema, dashboardSchema } from "@saqrih/validation";
import type { Response } from "express";
import type { PoolClient } from "pg";
import { monthRange, qatarMonth, summarise } from "../attendance/summary";
import { AuditService } from "../audit/audit.service";
import { PermissionGuard, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireTenant } from "../http/request";
import { parseInput } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";
import { qatarToday } from "../worker/queue";

type Cell = string | number | boolean | null;
interface Report {
  permission: Permission;
  header: string[];
  rows: (c: PoolClient, orgId: string, month: string) => Promise<Cell[][]>;
}
const day = (d: Date | null) => (d ? new Date(d.getTime() + 3 * 3_600_000).toISOString().slice(0, 10) : null);
const hours = (m: number) => Math.round((m / 60) * 100) / 100;

/** Monthly reports. Each needs the same permission as the screen it summarises, and never includes free text. */
const REPORTS: Record<string, Report> = {
  headcount: {
    permission: "employee.read",
    header: ["Branch", "Department", "Active", "Joined this month", "Left this month"],
    rows: async (c, orgId, month) => {
      const [from, to] = [`${month}-01`, `${qatarMonth(monthRange(month)[1])}-01`];
      const r = await c.query<{ branch: string | null; department: string | null; active: number; joined: number; left: number }>(
        `select b.name as branch, d.name as department,
                count(*) filter (where e.status = 'active')::int as active,
                count(*) filter (where e.joined_on >= $2::date and e.joined_on < $3::date)::int as joined,
                count(*) filter (where e.left_on >= $2::date and e.left_on < $3::date)::int as left
           from employee e left join branch b on b.id = e.branch_id left join department d on d.id = e.department_id
          where e.org_id = $1 group by 1, 2 order by 1 nulls last, 2 nulls last`, [orgId, from, to]);
      return r.rows.map((x) => [x.branch ?? "(none)", x.department ?? "(none)", x.active, x.joined, x.left]);
    },
  },
  leave: {
    permission: "leave.manage",
    header: ["Staff No", "Employee", "Type", "From", "To", "Days", "Status"],
    rows: async (c, orgId, month) => {
      const r = await c.query<{ staff_no: string; full_name: string; type: string; starts_on: string; ends_on: string; days: number; status: string }>(
        `select e.staff_no, e.full_name, l.type, l.starts_on::text, l.ends_on::text, l.days, l.status from leave_request l join employee e on e.id = l.employee_id
          where l.org_id = $1 and l.starts_on < ($2 || '-01')::date + interval '1 month' and l.ends_on >= ($2 || '-01')::date
          order by l.starts_on, lower(e.staff_no)`, [orgId, month]);
      return r.rows.map((x) => [x.staff_no, x.full_name, x.type, x.starts_on, x.ends_on, x.days, x.status]);
    },
  },
  attendance: {
    permission: "attendance.manage",
    header: ["Staff No", "Employee", "Days", "Hours", "Overtime hours", "Still clocked in", "Approved"],
    rows: async (c, orgId, month) => {
      const [from, to] = monthRange(month);
      const entries = (await c.query<{ employee_id: string; starts_at: Date; ends_at: Date | null }>(
        "select employee_id, starts_at, ends_at from attendance_entry where org_id = $1 and starts_at >= $2 and starts_at < $3", [orgId, from, to])).rows;
      const people = (await c.query<{ id: string; staff_no: string; full_name: string; approved: boolean }>(
        `select e.id, e.staff_no, e.full_name, exists (select 1 from attendance_month m where m.employee_id = e.id and m.month = $2) as approved
           from employee e where e.org_id = $1 and e.id = any($3) order by lower(e.staff_no)`, [orgId, month, [...new Set(entries.map((e) => e.employee_id))]])).rows;
      return people.map((p) => {
        const s = summarise(entries.filter((e) => e.employee_id === p.id).map((e) => ({ startsAt: e.starts_at, endsAt: e.ends_at })));
        return [p.staff_no, p.full_name, s.days, hours(s.workedMinutes), hours(s.overtimeMinutes), s.open, p.approved ? "yes" : "no"];
      });
    },
  },
  requests: {
    permission: "request.manage",
    header: ["Staff No", "Employee", "Request", "Urgent", "Status", "Sent", "Closed", "Days to close"],
    rows: async (c, orgId, month) => {
      const [from, to] = monthRange(month);
      const r = await c.query<{ staff_no: string; full_name: string; type: string; urgent: boolean; status: string; created_at: Date; updated_at: Date }>(
        `select e.staff_no, e.full_name, r.type, r.urgent, r.status, r.created_at, r.updated_at from staff_request r join employee e on e.id = r.employee_id
          where r.org_id = $1 and r.created_at >= $2 and r.created_at < $3 order by r.created_at`, [orgId, from, to]);
      return r.rows.map((x) => {
        const closed = !["open", "in_progress"].includes(x.status);
        return [x.staff_no, x.full_name, x.type, x.urgent ? "yes" : "no", x.status, day(x.created_at), closed ? day(x.updated_at) : null,
          closed ? Math.round((x.updated_at.getTime() - x.created_at.getTime()) / 86_400_000) : null];
      });
    },
  },
};

/** The company's dashboard and monthly reports. Every figure needs the permission of the screen it comes from. */
@Controller("orgs/:orgId")
@UseGuards(TenantGuard, PermissionGuard)
export class InsightsController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Get("dashboard")
  @RequirePermission("org.read")
  @ApiDoc({ tag: "dashboard", summary: "What needs attention today. A section is absent when the role may not see it", responses: { 200: { description: "OK", schema: dashboardSchema } } })
  async dashboard(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const has = (p: Permission) => t.permissions.has(p);
    const today = qatarToday();
    const month = today.slice(0, 7);
    const last = qatarMonth(new Date(monthRange(month)[0].getTime() - 1));
    const one = async <R>(c: PoolClient, sql: string, params: unknown[]) => (await c.query(sql, params)).rows[0] as R;
    return this.db.run(t, async (c) => ({
      ...(has("employee.read") && {
        people: await one(c, `select count(*) filter (where status = 'active')::int as active,
            count(*) filter (where joined_on >= ($2 || '-01')::date)::int as "joinedThisMonth" from employee where org_id = $1`, [t.orgId, month]),
      }),
      ...(has("request.manage") && {
        requests: await one(c, `select count(*)::int as open, count(*) filter (where urgent)::int as urgent from staff_request
            where org_id = $1 and status in ('open', 'in_progress')`, [t.orgId]),
      }),
      ...(has("leave.manage") && {
        leave: await one(c, `select count(*) filter (where status = 'pending')::int as pending,
            count(*) filter (where status = 'approved' and $2::date between starts_on and ends_on)::int as "awayToday" from leave_request where org_id = $1`, [t.orgId, today]),
      }),
      ...(has("attendance.manage") && {
        attendance: await one(c, `select (select count(*)::int from attendance_entry where org_id = $1 and ends_at is null) as "clockedIn",
            (select count(distinct a.employee_id)::int from attendance_entry a where a.org_id = $1 and a.starts_at >= $2 and a.starts_at < $3
               and not exists (select 1 from attendance_month m where m.employee_id = a.employee_id and m.month = $4)) as "unapprovedLastMonth"`,
          [t.orgId, ...monthRange(last), last]),
      }),
      ...(has("payroll.read") && {
        payroll: {
          month: last,
          state: (await one<{ state: string } | undefined>(c, `select case when f.published_at is not null then 'published' when f.id is not null then 'approved' else 'draft' end as state
              from payroll p left join payroll_file f on f.payroll_id = p.id and f.withdrawn_at is null where p.org_id = $1 and p.month = $2
              order by f.approved_at desc nulls last limit 1`, [t.orgId, last]))?.state ?? "none",
        },
      }),
    }));
  }

  @Get("reports/monthly/:kind")
  @RequirePermission("org.read")
  @ApiDoc({
    tag: "dashboard",
    summary: "A monthly CSV report: headcount, leave, attendance or requests (formula-safe; audited)",
    description: "headcount needs employee.read, leave leave.manage, attendance attendance.manage, requests request.manage. No free text is included.",
    query: attendanceMonthSchema,
    responses: { 200: { description: "CSV file, UTF-8 with BOM", contentType: "text/csv" }, 403: { description: "Not allowed for this report" }, 404: { description: "No such report" } },
  })
  async monthly(@Req() req: AppRequest, @Res({ passthrough: true }) res: Response, @Param("kind") kind: string, @Query() query: unknown) {
    const t = requireTenant(req);
    const report = Object.hasOwn(REPORTS, kind) ? REPORTS[kind] : undefined;
    if (!report) throw new NotFoundException({ error: "not_found" });
    const { month } = parseInput(attendanceMonthSchema, query, "invalid_query");
    if (!t.permissions.has(report.permission)) throw new ForbiddenException({ error: "forbidden" });
    const rows = await this.db.run(t, (c) => report.rows(c, t.orgId, month));
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: "report.export", resourceType: "report", resourceId: `${kind}:${month}`, outcome: "allowed", requestId: t.requestId });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${kind}-${month}.csv"`);
    return toCsv(report.header, rows);
  }
}
