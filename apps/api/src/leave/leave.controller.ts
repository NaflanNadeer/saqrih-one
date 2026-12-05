import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Post, Put, Query, Req, UseGuards } from "@nestjs/common";
import { leaveBalance } from "@saqrih/calculations";
import {
  errorResponseSchema,
  leaveAccountPutSchema,
  leaveCreateSchema,
  leaveDecideSchema,
  leaveListQuerySchema,
  leaveListSchema,
  leaveViewSchema,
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
import { membersWith } from "../self/self-service.controller";
import { qatarToday } from "../worker/queue";

const err = (description: string) => ({ description, schema: errorResponseSchema });
const okSchema = z.object({ ok: z.boolean() });
const idSchema = z.object({ id: uuidSchema });

interface Row {
  id: string; employee_id: string; full_name: string; staff_no: string; user_id: string | null; type: string; starts_on: string; ends_on: string; days: number;
  note: string | null; status: string; reason: string | null; created_at: Date;
}
interface Person { id: string; joined_on: string | null; left_on: string | null; opening_days: string | null; opening_on: string | null; contract_days: number | null; taken: string }

const SELECT = `select l.id, l.employee_id, e.full_name, e.staff_no, e.user_id, l.type, l.starts_on, l.ends_on, l.days, l.note, l.status, l.reason, l.created_at
  from leave_request l join employee e on e.id = l.employee_id`;
const toLeave = (r: Row) => ({
  id: r.id, employeeId: r.employee_id, employeeName: r.full_name, staffNo: r.staff_no, type: r.type, startsOn: r.starts_on, endsOn: r.ends_on, days: r.days,
  note: r.note, status: r.status, reason: r.reason, createdAt: r.created_at.toISOString(),
});

/** Annual leave left today, after approved leave (booked leave included). Null until HR has entered a starting balance. */
async function balances(c: PoolClient, orgId: string, employeeIds: string[]): Promise<Map<string, number | null>> {
  const rows = (
    await c.query<Person>(
      `select e.id, e.joined_on, e.left_on, a.opening_days, a.opening_on, a.contract_days,
              (select coalesce(sum(l.ends_on - greatest(l.starts_on, a.opening_on + 1) + 1), 0) from leave_request l
                where l.employee_id = e.id and l.type = 'annual' and l.status = 'approved' and l.ends_on > a.opening_on) as taken
         from employee e left join leave_account a on a.employee_id = e.id where e.org_id = $1 and e.id = any($2)`,
      [orgId, employeeIds],
    )
  ).rows;
  const today = qatarToday();
  return new Map(
    rows.map((p) => [
      p.id,
      p.joined_on && p.opening_on && p.opening_days !== null
        ? leaveBalance(
            { joinedOn: p.joined_on, openingDays: Number(p.opening_days), openingOn: p.opening_on, contractDays: p.contract_days, taken: Number(p.taken) },
            p.left_on && p.left_on < today ? p.left_on : today,
          )
        : null,
    ]),
  );
}

@Controller("orgs/:orgId")
@UseGuards(TenantGuard, PermissionGuard)
export class LeaveController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  private record(req: AppRequest, action: string, resourceType: string, resourceId: string) {
    const t = requireTenant(req);
    return this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action, resourceType, resourceId, outcome: "allowed", requestId: t.requestId });
  }

  private async view(c: PoolClient, orgId: string, employeeId: string) {
    const items = (await c.query<Row>(`${SELECT} where l.org_id = $1 and l.employee_id = $2 order by l.starts_on desc limit 200`, [orgId, employeeId])).rows;
    const a = (await c.query("select opening_days, opening_on, contract_days from leave_account where org_id = $1 and employee_id = $2", [orgId, employeeId])).rows[0];
    return {
      balance: (await balances(c, orgId, [employeeId])).get(employeeId) ?? null,
      account: a ? { days: Number(a.opening_days), asOf: a.opening_on as string, contractDays: a.contract_days as number | null } : null,
      items: items.map(toLeave),
    };
  }

  /** One person is never away twice: the lock makes two requests at once wait for each other. */
  private async insert(c: PoolClient, t: { orgId: string; userId: string }, employeeId: string, body: z.infer<typeof leaveCreateSchema>, status: "pending" | "approved") {
    await c.query("select pg_advisory_xact_lock(hashtextextended('leave:' || $1, 20))", [employeeId]);
    const overlap = await c.query("select 1 from leave_request where employee_id = $1 and status in ('pending', 'approved') and starts_on <= $3 and ends_on >= $2", [employeeId, body.startsOn, body.endsOn]);
    if (overlap.rowCount) throw new ConflictException({ error: "leave_overlap" });
    const id = uuidv7();
    await c.query(
      `insert into leave_request (id, org_id, employee_id, type, starts_on, ends_on, note, status, created_by, decided_by, decided_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [id, t.orgId, employeeId, body.type, body.startsOn, body.endsOn, body.note || null, status, t.userId, status === "approved" ? t.userId : null, status === "approved" ? new Date() : null],
    );
    return id;
  }

  /** In-app only. Never the type, note or reason: they can reveal health information. */
  private async notify(c: PoolClient, orgId: string, userIds: string[], kind: "leave.requested" | "leave.decided", l: Pick<Row, "full_name" | "staff_no" | "starts_on" | "ends_on" | "status">) {
    const data = { employeeName: l.full_name, staffNo: l.staff_no, startsOn: l.starts_on, endsOn: l.ends_on, status: l.status };
    for (const u of userIds) await c.query("insert into notification (id, org_id, user_id, kind, data) values ($1, $2, $3, $4, $5)", [uuidv7(), orgId, u, kind, JSON.stringify(data)]);
  }

  // --- HR -----------------------------------------------------------------------------------------

  @Get("leave")
  @RequirePermission("leave.manage")
  @ApiDoc({
    tag: "leave",
    summary: "Requests waiting for a decision, or approved leave from today on (audited)",
    query: leaveListQuerySchema,
    responses: { 200: { description: "OK, earliest first", schema: leaveListSchema }, 400: err("Invalid query") },
  })
  async list(@Req() req: AppRequest, @Query() query: unknown) {
    const t = requireTenant(req);
    const { status } = parseInput(leaveListQuerySchema, query, "invalid_query");
    const items = await this.db.run(t, async (c) => {
      const rows = (
        await c.query<Row>(`${SELECT} where l.org_id = $1 and l.status = $2 and ($2 = 'pending' or l.ends_on >= $3) order by l.starts_on, l.id limit 500`, [t.orgId, status, qatarToday()])
      ).rows;
      const left = await balances(c, t.orgId, [...new Set(rows.map((r) => r.employee_id))]);
      return rows.map((r) => ({ ...toLeave(r), balance: left.get(r.employee_id) ?? null }));
    });
    await this.record(req, "leave.list", "organisation", t.orgId);
    return { items };
  }

  @Post("leave/:leaveId/decide")
  @HttpCode(200)
  @RequirePermission("leave.manage")
  @ApiDoc({
    tag: "leave",
    summary: "Approve or reject a request, or cancel approved leave (the worker is notified)",
    body: leaveDecideSchema,
    responses: { 200: { description: "Done", schema: okSchema }, 404: err("Not found"), 409: err("leave_already_decided") },
  })
  async decide(@Req() req: AppRequest, @Param("leaveId") leaveId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(leaveId);
    const b = parseInput(leaveDecideSchema, body);
    await this.db.run(t, async (c) => {
      const l = (await c.query<Row>(`${SELECT} where l.org_id = $1 and l.id = $2`, [t.orgId, id])).rows[0];
      if (!l) throw new NotFoundException({ error: "not_found" });
      const r = await c.query("update leave_request set status = $3, reason = $4, decided_by = $5, decided_at = now() where org_id = $1 and id = $2 and status = $6", [
        t.orgId, id, b.status, b.reason || null, t.userId, b.status === "cancelled" ? "approved" : "pending",
      ]);
      if (!r.rowCount) throw new ConflictException({ error: "leave_already_decided" });
      if (l.user_id) await this.notify(c, t.orgId, [l.user_id], "leave.decided", { ...l, status: b.status });
    });
    await this.record(req, "leave.decide", "leave_request", id);
    return { ok: true };
  }

  @Get("employees/:employeeId/leave")
  @RequirePermission("leave.manage")
  @ApiDoc({ tag: "leave", summary: "One employee's leave and annual balance (audited)", responses: { 200: { description: "OK", schema: leaveViewSchema } } })
  async employee(@Req() req: AppRequest, @Param("employeeId") employeeId: string) {
    const t = requireTenant(req);
    const id = pathId(employeeId);
    const v = await this.db.run(t, (c) => this.view(c, t.orgId, id));
    await this.record(req, "leave.read", "employee", id);
    return v;
  }

  @Post("employees/:employeeId/leave")
  @HttpCode(201)
  @RequirePermission("leave.manage")
  @ApiDoc({
    tag: "leave",
    summary: "Record leave for an employee (approved at once)",
    body: leaveCreateSchema,
    responses: { 201: { description: "Recorded", schema: idSchema }, 400: err("Invalid body"), 404: err("Not found"), 409: err("leave_overlap") },
  })
  async add(@Req() req: AppRequest, @Param("employeeId") employeeId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const emp = pathId(employeeId);
    const b = parseInput(leaveCreateSchema, body);
    const id = await this.db.run(t, async (c) => {
      if (!(await c.query("select 1 from employee where org_id = $1 and id = $2", [t.orgId, emp])).rowCount) throw new NotFoundException({ error: "not_found" });
      return this.insert(c, t, emp, b, "approved");
    });
    await this.record(req, "leave.create", "leave_request", id);
    return { id };
  }

  @Put("employees/:employeeId/leave-balance")
  @RequirePermission("leave.manage")
  @ApiDoc({
    tag: "leave",
    summary: "Set the annual leave balance on a given day; it is calculated from then on",
    description: "The law's minimum applies (21 days a year, 28 after five years) unless contractDays is higher.",
    body: leaveAccountPutSchema,
    responses: { 200: { description: "Saved", schema: okSchema }, 400: err("Invalid body, or no_joining_date"), 404: err("Not found") },
  })
  async setBalance(@Req() req: AppRequest, @Param("employeeId") employeeId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(employeeId);
    const b = parseInput(leaveAccountPutSchema, body);
    if (b.asOf > qatarToday()) throw new BadRequestException({ error: "invalid_body", fields: ["asOf"] });
    await this.db.run(t, async (c) => {
      const e = (await c.query<{ joined_on: string | null }>("select joined_on from employee where org_id = $1 and id = $2", [t.orgId, id])).rows[0];
      if (!e) throw new NotFoundException({ error: "not_found" });
      if (!e.joined_on) throw new BadRequestException({ error: "no_joining_date" });
      await c.query(
        `insert into leave_account (employee_id, org_id, opening_days, opening_on, contract_days, updated_by) values ($1, $2, $3, $4, $5, $6)
         on conflict (employee_id) do update set opening_days = $3, opening_on = $4, contract_days = $5, updated_by = $6, updated_at = now()`,
        [id, t.orgId, b.days, b.asOf, b.contractDays, t.userId],
      );
    });
    await this.record(req, "leave.balance_update", "employee", id);
    return { ok: true };
  }

  // --- The worker ---------------------------------------------------------------------------------

  private async me(c: PoolClient, t: { orgId: string; userId: string }) {
    const e = (await c.query<{ id: string; full_name: string; staff_no: string }>("select id, full_name, staff_no from employee where org_id = $1 and user_id = $2", [t.orgId, t.userId])).rows[0];
    if (!e) throw new NotFoundException({ error: "not_linked" });
    return e;
  }

  @Get("self/leave")
  @RequirePermission("self.read")
  @ApiDoc({ tag: "self-service", summary: "My leave and annual balance", responses: { 200: { description: "OK", schema: leaveViewSchema }, 404: err("not_linked") } })
  async mine(@Req() req: AppRequest) {
    const t = requireTenant(req);
    return this.db.run(t, async (c) => this.view(c, t.orgId, (await this.me(c, t)).id));
  }

  @Post("self/leave")
  @HttpCode(201)
  @RequirePermission("self.leave.request")
  @ApiDoc({ tag: "self-service", summary: "Ask for leave (HR is notified)", body: leaveCreateSchema, responses: { 201: { description: "Waiting for HR", schema: idSchema }, 400: err("Invalid body"), 409: err("leave_overlap") } })
  async ask(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const b = parseInput(leaveCreateSchema, body);
    const id = await this.db.run(t, async (c) => {
      const e = await this.me(c, t);
      const leaveId = await this.insert(c, t, e.id, b, "pending");
      await this.notify(c, t.orgId, await membersWith(c, t.orgId, "leave.manage"), "leave.requested", { ...e, starts_on: b.startsOn, ends_on: b.endsOn, status: "pending" });
      return leaveId;
    });
    await this.record(req, "leave.request", "leave_request", id);
    return { id };
  }

  @Post("self/leave/:leaveId/cancel")
  @HttpCode(200)
  @RequirePermission("self.leave.request")
  @ApiDoc({ tag: "self-service", summary: "Withdraw my request (only while it is waiting)", responses: { 200: { description: "Withdrawn", schema: okSchema }, 404: err("Not found, not mine, or already decided") } })
  async withdraw(@Req() req: AppRequest, @Param("leaveId") leaveId: string) {
    const t = requireTenant(req);
    const id = pathId(leaveId);
    const r = await this.db.run(t, async (c) =>
      c.query("update leave_request set status = 'cancelled' where org_id = $1 and id = $2 and employee_id = $3 and status = 'pending'", [t.orgId, id, (await this.me(c, t)).id]),
    );
    if (!r.rowCount) throw new NotFoundException({ error: "not_found" });
    await this.record(req, "leave.withdraw", "leave_request", id);
    return { ok: true };
  }
}
