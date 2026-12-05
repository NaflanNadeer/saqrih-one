import { Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import {
  attendanceEmployeeSchema,
  attendanceEntryInputSchema,
  attendanceListSchema,
  attendanceMonthSchema,
  errorResponseSchema,
  uuidSchema,
} from "@saqrih/validation";
import type { PoolClient } from "pg";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { PermissionGuard, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";
import { monthRange, qatarMonth, summarise } from "./summary";

const err = (description: string) => ({ description, schema: errorResponseSchema });
const okSchema = z.object({ ok: z.boolean() });
const idSchema = z.object({ id: uuidSchema });
const MAX_MS = 24 * 3_600_000;
interface Tenant { orgId: string; userId: string }
interface Entry { id: string; employee_id: string; starts_at: Date; ends_at: Date | null; source: string; changed: boolean }

const ENTRIES = `select a.id, a.employee_id, a.starts_at, a.ends_at, a.source, exists (select 1 from attendance_change c where c.entry_id = a.id) as changed
  from attendance_entry a where a.org_id = $1`;

/**
 * Time worked, from the worker's clock and HR's corrections. An approved month is locked and its overtime is what a
 * payroll started afterwards uses. Never agencies or Saqrih support; no location or biometrics.
 */
@Controller("orgs/:orgId")
@UseGuards(TenantGuard, PermissionGuard)
export class AttendanceController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  private record(req: AppRequest, action: string, resourceType: string, resourceId: string) {
    const t = requireTenant(req);
    return this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action, resourceType, resourceId, outcome: "allowed", requestId: t.requestId });
  }

  private async employee(c: PoolClient, t: Tenant, id: string) {
    const e = (await c.query<{ id: string; full_name: string; staff_no: string; user_id: string | null }>(
      "select id, full_name, staff_no, user_id from employee where org_id = $1 and id = $2", [t.orgId, id])).rows[0];
    if (!e) throw new NotFoundException({ error: "not_found" });
    return e;
  }

  /** Refuses a change that touches an approved month. Locks the employee's rows so two changes cannot race. */
  private async unlocked(c: PoolClient, t: Tenant, employeeId: string, ...times: Date[]) {
    await c.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`attendance:${employeeId}`]);
    const months = [...new Set(times.map(qatarMonth))];
    const r = await c.query("select 1 from attendance_month where org_id = $1 and employee_id = $2 and month = any($3)", [t.orgId, employeeId, months]);
    if (r.rowCount) throw new ConflictException({ error: "month_approved" });
  }

  private async noOverlap(c: PoolClient, t: Tenant, employeeId: string, starts: Date, ends: Date, except: string | null) {
    const r = await c.query(
      "select 1 from attendance_entry where org_id = $1 and employee_id = $2 and id is distinct from $5 and starts_at < $4 and coalesce(ends_at, 'infinity') > $3",
      [t.orgId, employeeId, starts, ends, except]);
    if (r.rowCount) throw new ConflictException({ error: "overlaps" });
  }

  private times(body: unknown) {
    const b = parseInput(attendanceEntryInputSchema, body);
    const [starts, ends] = [new Date(b.startsAt), new Date(b.endsAt)];
    if (ends < starts || ends.getTime() - starts.getTime() > MAX_MS || ends.getTime() > Date.now() + 5 * 60_000) throw new ConflictException({ error: "invalid_times" });
    return { starts, ends, reason: b.reason };
  }

  /** One person's month: entries, totals and the approval. */
  private async month(c: PoolClient, t: Tenant, employeeId: string, month: string) {
    const [from, to] = monthRange(month);
    const rows = (await c.query<Entry>(`${ENTRIES} and a.employee_id = $2 and a.starts_at >= $3 and a.starts_at < $4 order by a.starts_at`, [t.orgId, employeeId, from, to])).rows;
    const approval = (await c.query<{ overtime_minutes: number; name: string; approved_at: Date }>(
      `select m.overtime_minutes, u.display_name as name, m.approved_at from attendance_month m join app_user u on u.id = m.approved_by
        where m.org_id = $1 and m.employee_id = $2 and m.month = $3`, [t.orgId, employeeId, month])).rows[0];
    return {
      entries: rows.map((e) => ({ id: e.id, startsAt: e.starts_at.toISOString(), endsAt: e.ends_at?.toISOString() ?? null, source: e.source, changed: e.changed })),
      summary: summarise(rows.map((e) => ({ startsAt: e.starts_at, endsAt: e.ends_at }))),
      approval: approval ? { overtimeMinutes: approval.overtime_minutes, by: approval.name, at: approval.approved_at.toISOString() } : null,
    };
  }

  // --- HR -----------------------------------------------------------------------------------------

  @Get("attendance")
  @RequirePermission("attendance.manage")
  @ApiDoc({ tag: "attendance", summary: "Everyone's totals for a month (Qatar time)", query: attendanceMonthSchema, responses: { 200: { description: "OK", schema: attendanceListSchema }, 400: err("Invalid query") } })
  async list(@Req() req: AppRequest, @Query() query: unknown) {
    const t = requireTenant(req);
    const { month } = parseInput(attendanceMonthSchema, query, "invalid_query");
    const [from, to] = monthRange(month);
    const { people, entries, approved } = await this.db.run(t, async (c) => ({
      people: (await c.query<{ id: string; full_name: string; staff_no: string }>(
        `select e.id, e.full_name, e.staff_no from employee e where e.org_id = $1
            and (e.status = 'active' or exists (select 1 from attendance_entry a where a.employee_id = e.id and a.starts_at >= $2 and a.starts_at < $3))
          order by lower(e.full_name), e.id limit 2000`, [t.orgId, from, to])).rows,
      entries: (await c.query<Entry>(`${ENTRIES} and a.starts_at >= $2 and a.starts_at < $3`, [t.orgId, from, to])).rows,
      approved: new Set((await c.query<{ employee_id: string }>("select employee_id from attendance_month where org_id = $1 and month = $2", [t.orgId, month])).rows.map((r) => r.employee_id)),
    }));
    return {
      items: people.map((p) => ({
        employeeId: p.id, employeeName: p.full_name, staffNo: p.staff_no, approved: approved.has(p.id),
        ...summarise(entries.filter((e) => e.employee_id === p.id).map((e) => ({ startsAt: e.starts_at, endsAt: e.ends_at }))),
      })),
    };
  }

  @Get("employees/:employeeId/attendance")
  @RequirePermission("attendance.manage")
  @ApiDoc({ tag: "attendance", summary: "One person's entries, totals and approval for a month", query: attendanceMonthSchema, responses: { 200: { description: "OK", schema: attendanceEmployeeSchema }, 404: err("Not found") } })
  async one(@Req() req: AppRequest, @Param("employeeId") employeeId: string, @Query() query: unknown) {
    const t = requireTenant(req);
    const id = pathId(employeeId);
    const { month } = parseInput(attendanceMonthSchema, query, "invalid_query");
    return this.db.run(t, async (c) => {
      const e = await this.employee(c, t, id);
      return { employeeName: e.full_name, staffNo: e.staff_no, ...(await this.month(c, t, id, month)) };
    });
  }

  @Post("employees/:employeeId/attendance")
  @HttpCode(201)
  @RequirePermission("attendance.manage")
  @ApiDoc({
    tag: "attendance",
    summary: "Add time the worker did not clock (with a reason)",
    body: attendanceEntryInputSchema,
    responses: { 201: { description: "Added", schema: idSchema }, 404: err("Not found"), 409: err("invalid_times, overlaps or month_approved") },
  })
  async add(@Req() req: AppRequest, @Param("employeeId") employeeId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(employeeId);
    const { starts, ends, reason } = this.times(body);
    const entry = uuidv7();
    await this.db.run(t, async (c) => {
      await this.employee(c, t, id);
      await this.unlocked(c, t, id, starts);
      await this.noOverlap(c, t, id, starts, ends, null);
      await c.query("insert into attendance_entry (id, org_id, employee_id, starts_at, ends_at, source, created_by) values ($1, $2, $3, $4, $5, 'hr', $6)", [entry, t.orgId, id, starts, ends, t.userId]);
      await c.query("insert into attendance_change (id, org_id, entry_id, changed_by, new_starts, new_ends, reason) values ($1, $2, $3, $4, $5, $6, $7)", [uuidv7(), t.orgId, entry, t.userId, starts, ends, reason]);
    });
    await this.record(req, "attendance.add", "attendance_entry", entry);
    return { id: entry };
  }

  @Post("attendance/:entryId/correct")
  @HttpCode(200)
  @RequirePermission("attendance.manage")
  @ApiDoc({
    tag: "attendance",
    summary: "Correct an entry, or close one the worker forgot to clock out of (with a reason; the old times are kept)",
    body: attendanceEntryInputSchema,
    responses: { 200: { description: "Saved", schema: okSchema }, 404: err("Not found"), 409: err("invalid_times, overlaps or month_approved") },
  })
  async correct(@Req() req: AppRequest, @Param("entryId") entryId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(entryId);
    const { starts, ends, reason } = this.times(body);
    await this.db.run(t, async (c) => {
      const e = (await c.query<Entry>(`${ENTRIES} and a.id = $2`, [t.orgId, id])).rows[0];
      if (!e) throw new NotFoundException({ error: "not_found" });
      await this.unlocked(c, t, e.employee_id, e.starts_at, starts);
      await this.noOverlap(c, t, e.employee_id, starts, ends, id);
      await c.query("update attendance_entry set starts_at = $3, ends_at = $4, updated_at = now() where org_id = $1 and id = $2", [t.orgId, id, starts, ends]);
      await c.query(
        "insert into attendance_change (id, org_id, entry_id, changed_by, old_starts, old_ends, new_starts, new_ends, reason) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
        [uuidv7(), t.orgId, id, t.userId, e.starts_at, e.ends_at, starts, ends, reason]);
    });
    await this.record(req, "attendance.correct", "attendance_entry", id);
    return { ok: true };
  }

  @Post("employees/:employeeId/attendance/approve")
  @HttpCode(200)
  @RequirePermission("attendance.manage")
  @ApiDoc({
    tag: "attendance",
    summary: "Approve a month: locks its entries, and a payroll started afterwards uses its overtime hours",
    body: attendanceMonthSchema,
    responses: { 200: { description: "Approved", schema: okSchema }, 404: err("Not found"), 409: err("open_entries, own_timesheet or month_approved") },
  })
  async approve(@Req() req: AppRequest, @Param("employeeId") employeeId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(employeeId);
    const { month } = parseInput(attendanceMonthSchema, body);
    await this.db.run(t, async (c) => {
      const e = await this.employee(c, t, id);
      if (e.user_id === t.userId) throw new ConflictException({ error: "own_timesheet" });
      await this.unlocked(c, t, id, monthRange(month)[0]);
      const { summary } = await this.month(c, t, id, month);
      if (summary.open) throw new ConflictException({ error: "open_entries" });
      await c.query("insert into attendance_month (employee_id, org_id, month, worked_minutes, overtime_minutes, approved_by) values ($1, $2, $3, $4, $5, $6)",
        [id, t.orgId, month, summary.workedMinutes, summary.overtimeMinutes, t.userId]);
    });
    await this.record(req, "attendance.approve", "employee", id);
    return { ok: true };
  }

  @Post("employees/:employeeId/attendance/reopen")
  @HttpCode(200)
  @RequirePermission("attendance.manage")
  @ApiDoc({ tag: "attendance", summary: "Undo an approval so the month can be corrected. Payroll lines already made keep their hours", body: attendanceMonthSchema, responses: { 200: { description: "Reopened", schema: okSchema }, 404: err("Not approved") } })
  async reopen(@Req() req: AppRequest, @Param("employeeId") employeeId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(employeeId);
    const { month } = parseInput(attendanceMonthSchema, body);
    const r = await this.db.run(t, (c) => c.query("delete from attendance_month where org_id = $1 and employee_id = $2 and month = $3", [t.orgId, id, month]));
    if (!r.rowCount) throw new NotFoundException({ error: "not_found" });
    await this.record(req, "attendance.reopen", "employee", id);
    return { ok: true };
  }

  // --- The worker ---------------------------------------------------------------------------------

  private async me(c: PoolClient, t: Tenant) {
    const e = (await c.query<{ id: string }>("select id from employee where org_id = $1 and user_id = $2", [t.orgId, t.userId])).rows[0];
    if (!e) throw new NotFoundException({ error: "not_linked" });
    return e.id;
  }

  @Get("self/attendance")
  @RequirePermission("self.attendance")
  @ApiDoc({ tag: "self-service", summary: "My time for a month", query: attendanceMonthSchema, responses: { 200: { description: "OK", schema: attendanceEmployeeSchema.omit({ employeeName: true, staffNo: true }) }, 404: err("not_linked") } })
  async mine(@Req() req: AppRequest, @Query() query: unknown) {
    const t = requireTenant(req);
    const { month } = parseInput(attendanceMonthSchema, query, "invalid_query");
    return this.db.run(t, async (c) => this.month(c, t, await this.me(c, t), month));
  }

  @Post("self/attendance/clock-in")
  @HttpCode(201)
  @RequirePermission("self.attendance")
  @ApiDoc({ tag: "self-service", summary: "Clock in now (the server's time; no location)", responses: { 201: { description: "Clocked in", schema: idSchema }, 404: err("not_linked"), 409: err("already_clocked_in, overlaps or month_approved") } })
  async clockIn(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const id = uuidv7();
    await this.db.run(t, async (c) => {
      const me = await this.me(c, t);
      const now = new Date();
      await this.unlocked(c, t, me, now);
      if ((await c.query("select 1 from attendance_entry where org_id = $1 and employee_id = $2 and ends_at is null", [t.orgId, me])).rowCount) throw new ConflictException({ error: "already_clocked_in" });
      await this.noOverlap(c, t, me, now, now, null);
      await c.query("insert into attendance_entry (id, org_id, employee_id, starts_at, source, created_by) values ($1, $2, $3, $4, 'clock', $5)", [id, t.orgId, me, now, t.userId]);
    });
    await this.record(req, "attendance.clock_in", "attendance_entry", id);
    return { id };
  }

  @Post("self/attendance/clock-out")
  @HttpCode(200)
  @RequirePermission("self.attendance")
  @ApiDoc({ tag: "self-service", summary: "Clock out now", responses: { 200: { description: "Clocked out", schema: okSchema }, 404: err("not_linked"), 409: err("not_clocked_in, too_late (over 24 hours: ask HR) or month_approved") } })
  async clockOut(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const id = await this.db.run(t, async (c) => {
      const me = await this.me(c, t);
      const open = (await c.query<{ id: string; starts_at: Date }>("select id, starts_at from attendance_entry where org_id = $1 and employee_id = $2 and ends_at is null", [t.orgId, me])).rows[0];
      if (!open) throw new ConflictException({ error: "not_clocked_in" });
      const now = new Date();
      if (now.getTime() - open.starts_at.getTime() > MAX_MS) throw new ConflictException({ error: "too_late" });
      await this.unlocked(c, t, me, open.starts_at);
      await c.query("update attendance_entry set ends_at = $3, updated_at = now() where org_id = $1 and id = $2", [t.orgId, open.id, now]);
      return open.id;
    });
    await this.record(req, "attendance.clock_out", "attendance_entry", id);
    return { ok: true };
  }
}
