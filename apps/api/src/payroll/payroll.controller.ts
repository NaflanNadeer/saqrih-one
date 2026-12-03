import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, Req, Res, UseGuards } from "@nestjs/common";
import { type WpsEmployer, type WpsRecord, WPS_BANKS, WPS_PAYER_BANKS, buildSif, checkWps, isQatarIban, wpsNet } from "@saqrih/calculations";
import {
  employeePayPutSchema,
  employeePaySchema,
  errorResponseSchema,
  payrollApproveSchema,
  payrollCreateSchema,
  payrollEmployerPutSchema,
  payrollEmployerSchema,
  payrollLinePatchSchema,
  payrollListSchema,
  payrollSchema,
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
import { FieldCrypto, last4 } from "../platform/crypto";
import { clock } from "../worker/queue";

const err = (description: string) => ({ description, schema: errorResponseSchema });
const idSchema = z.object({ id: uuidSchema });
const okSchema = z.object({ ok: z.boolean() });
const masked = (l4: string) => `•••• ${l4}`;
const dirhams = (qar: number) => Math.round(qar * 100);
const qar = (d: number) => d / 100;

/** Whether the WPS file may be downloaded here. Off in production until a bank has accepted a test file. */
export class WpsExports {
  constructor(readonly enabled: boolean) {}
}

interface LineRow {
  employee_id: string; staff_no: string; full_name: string; included: boolean; days: number;
  basic: number; housing: number; food: number; transport: number; overtime: number; overtime_hours: number; other_income: number; deductions: number;
  deduction_code: string | null; payment_type: string | null; notes: string | null;
  bank: string; account_enc: Buffer; account_last4: string; pay_updated_by: string;
  qid_id: string | null; qid_enc: Buffer | null; visa_id: string | null; visa_enc: Buffer | null;
}
interface FileRow {
  id: string; file_name: string; records: number; total: string; approved_by: string; approved_at: Date; downloaded_at: Date | null; withdrawn_at: Date | null;
}

/** The newest document of one built-in type that has a number. */
const identity = (alias: string, code: "QID" | "VISA") =>
  `left join lateral (select d.id, d.number_enc from document d join document_type t on t.id = d.type_id
      where d.org_id = l.org_id and d.employee_id = l.employee_id and t.code = '${code}' and t.org_id is null and d.archived_at is null and d.number_enc is not null
      order by d.expires_on desc nulls last, d.id desc limit 1) ${alias} on true`;

/** Employed on at least one day of the month ($1 = org, $2 = YYYY-MM). */
const EMPLOYED = `e.org_id = $1 and (e.status = 'active' or (e.status = 'left' and e.left_on >= ($2::text || '-01')::date))
  and (e.joined_on is null or e.joined_on < ($2::text || '-01')::date + interval '1 month')`;

@Controller("orgs/:orgId")
@UseGuards(TenantGuard, PermissionGuard)
export class PayrollController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly exports: WpsExports,
  ) {}

  private record(req: AppRequest, action: string, resourceType: string, resourceId: string) {
    const t = requireTenant(req);
    return this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action, resourceType, resourceId, outcome: "allowed", requestId: t.requestId });
  }

  @Get("payroll-employer")
  @RequirePermission("payroll.read")
  @ApiDoc({ tag: "payroll", summary: "The company's WPS details (IBAN masked)", responses: { 200: { description: "OK; null until entered", schema: z.object({ employer: payrollEmployerSchema.nullable() }) } } })
  async employer(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const r = await this.db.run(t, async (c) => (await c.query("select * from payroll_employer where org_id = $1", [t.orgId])).rows[0]);
    return { employer: r ? { employerEid: r.employer_eid, payerEid: r.payer_eid, payerBank: r.payer_bank, ibanMasked: masked(r.iban_last4) } : null };
  }

  @Put("payroll-employer")
  @RequirePermission("payroll.write")
  @ApiDoc({ tag: "payroll", summary: "Set the company's WPS details", body: payrollEmployerPutSchema, responses: { 200: { description: "Saved", schema: okSchema }, 400: err("Invalid body or invalid_iban") } })
  async setEmployer(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const b = parseInput(payrollEmployerPutSchema, body);
    if (!(WPS_PAYER_BANKS as readonly string[]).includes(b.payerBank)) throw new BadRequestException({ error: "invalid_body", fields: ["payerBank"] });
    if (b.payerIban && !isQatarIban(b.payerIban)) throw new BadRequestException({ error: "invalid_iban", fields: ["payerIban"] });
    const v = [t.orgId, b.employerEid, b.payerEid, b.payerBank, t.userId];
    const done = await this.db.run(t, (c) =>
      b.payerIban
        ? c.query(
            `insert into payroll_employer (org_id, employer_eid, payer_eid, payer_bank, updated_by, iban_enc, iban_last4) values ($1, $2, $3, $4, $5, $6, $7)
             on conflict (org_id) do update set employer_eid = $2, payer_eid = $3, payer_bank = $4, updated_by = $5, iban_enc = $6, iban_last4 = $7, updated_at = now()`,
            [...v, this.crypto.encrypt(t.orgId, "payroll", Buffer.from(b.payerIban), `employer:${t.orgId}`), last4(b.payerIban)],
          )
        : c.query("update payroll_employer set employer_eid = $2, payer_eid = $3, payer_bank = $4, updated_by = $5, updated_at = now() where org_id = $1", v),
    );
    if (!done.rowCount) throw new BadRequestException({ error: "invalid_body", fields: ["payerIban"] });
    await this.record(req, "payroll.employer_update", "organisation", t.orgId);
    return { ok: true };
  }

  @Get("employees/:employeeId/pay")
  @RequirePermission("payroll.read")
  @ApiDoc({ tag: "payroll", summary: "One employee's salary and bank details (account masked; audited)", responses: { 200: { description: "OK; null until entered", schema: z.object({ pay: employeePaySchema.nullable() }) } } })
  async pay(@Req() req: AppRequest, @Param("employeeId") employeeId: string) {
    const t = requireTenant(req);
    const id = pathId(employeeId);
    const r = await this.db.run(t, async (c) => (await c.query("select * from employee_pay where org_id = $1 and employee_id = $2", [t.orgId, id])).rows[0]);
    await this.record(req, "payroll.pay_read", "employee", id);
    return {
      pay: r ? { basic: qar(r.basic), housing: qar(r.housing), food: qar(r.food), transport: qar(r.transport), bank: r.bank, accountMasked: masked(r.account_last4) } : null,
    };
  }

  @Put("employees/:employeeId/pay")
  @RequirePermission("payroll.write")
  @ApiDoc({
    tag: "payroll",
    summary: "Set one employee's salary and bank details",
    description: "Payrolls already started keep their amounts, but always use the current bank account.",
    body: employeePayPutSchema,
    responses: { 200: { description: "Saved", schema: okSchema }, 400: err("Invalid body or invalid_iban"), 404: err("Not found") },
  })
  async setPay(@Req() req: AppRequest, @Param("employeeId") employeeId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(employeeId);
    const b = parseInput(employeePayPutSchema, body);
    if (!Object.hasOwn(WPS_BANKS, b.bank)) throw new BadRequestException({ error: "invalid_body", fields: ["bank"] });
    if (b.account?.startsWith("QA") && !isQatarIban(b.account)) throw new BadRequestException({ error: "invalid_iban", fields: ["account"] });
    await this.db.run(t, async (c) => {
      if (!(await c.query("select 1 from employee where org_id = $1 and id = $2", [t.orgId, id])).rowCount) throw new NotFoundException({ error: "not_found" });
      const v = [id, t.orgId, dirhams(b.basic), dirhams(b.housing), dirhams(b.food), dirhams(b.transport), b.bank, t.userId];
      const r = b.account
        ? await c.query(
            `insert into employee_pay (employee_id, org_id, basic, housing, food, transport, bank, updated_by, account_enc, account_last4) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             on conflict (employee_id) do update set basic = $3, housing = $4, food = $5, transport = $6, bank = $7, updated_by = $8, account_enc = $9, account_last4 = $10, updated_at = now()`,
            [...v, this.crypto.encrypt(t.orgId, "payroll", Buffer.from(b.account), `employee:${id}`), last4(b.account)],
          )
        : await c.query(
            "update employee_pay set basic = $3, housing = $4, food = $5, transport = $6, bank = $7, updated_by = $8, updated_at = now() where employee_id = $1 and org_id = $2",
            v,
          );
      if (!r.rowCount) throw new BadRequestException({ error: "invalid_body", fields: ["account"] });
    });
    await this.record(req, "payroll.pay_update", "employee", id);
    return { ok: true };
  }

  @Get("payrolls")
  @RequirePermission("payroll.read")
  @ApiDoc({ tag: "payroll", summary: "List monthly payrolls, newest first", responses: { 200: { description: "OK", schema: payrollListSchema } } })
  async list(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const items = await this.db.run(t, async (c) =>
      (
        await c.query(
          `select p.id, p.month, exists (select 1 from payroll_file f where f.payroll_id = p.id and f.withdrawn_at is null) as approved
             from payroll p where p.org_id = $1 order by p.month desc`,
          [t.orgId],
        )
      ).rows,
    );
    return { items };
  }

  @Post("payrolls")
  @HttpCode(200)
  @RequirePermission("payroll.write")
  @ApiDoc({
    tag: "payroll",
    summary: "Start a month's payroll, or add employees missing from it",
    description: "Adds everyone employed that month who has salary details. Existing lines are never changed.",
    body: payrollCreateSchema,
    responses: { 200: { description: "The payroll", schema: idSchema }, 400: err("Invalid body"), 409: err("payroll_approved") },
  })
  async create(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const { month } = parseInput(payrollCreateSchema, body);
    const id = await this.db.run(t, async (c) => {
      await c.query("insert into payroll (id, org_id, month, editors) values ($1, $2, $3, array[$4::uuid]) on conflict (org_id, month) do nothing", [uuidv7(), t.orgId, month, t.userId]);
      const p = (await c.query<{ id: string }>("select id from payroll where org_id = $1 and month = $2", [t.orgId, month])).rows[0]!;
      await this.editable(c, t, p.id);
      await c.query(
        `insert into payroll_line (payroll_id, employee_id, org_id, basic, housing, food, transport)
         select $3, e.id, e.org_id, s.basic, s.housing, s.food, s.transport from employee e join employee_pay s on s.employee_id = e.id
          where ${EMPLOYED} on conflict do nothing`,
        [t.orgId, month, p.id],
      );
      return p.id;
    });
    await this.record(req, "payroll.create", "payroll", id);
    return { id };
  }

  /** Locks the payroll for a change, refuses if it is approved, and remembers who changed it. */
  private async editable(c: PoolClient, t: { orgId: string; userId: string }, id: string) {
    const r = await c.query("update payroll set editors = case when $3 = any(editors) then editors else editors || $3::uuid end where org_id = $1 and id = $2", [t.orgId, id, t.userId]);
    if (!r.rowCount) throw new NotFoundException({ error: "not_found" });
    if ((await c.query("select 1 from payroll_file where payroll_id = $1 and withdrawn_at is null", [id])).rowCount) throw new ConflictException({ error: "payroll_approved" });
  }

  /** Everything about one payroll as it stands now, and the records its file would contain. */
  private async read(c: PoolClient, t: { orgId: string; userId: string }, id: string, lock = false) {
    const p = (await c.query<{ month: string; editors: string[] }>(`select month, editors from payroll where org_id = $1 and id = $2 ${lock ? "for update" : ""}`, [t.orgId, id])).rows[0];
    if (!p) throw new NotFoundException({ error: "not_found" });
    const e = (await c.query("select * from payroll_employer where org_id = $1", [t.orgId])).rows[0];
    const lines = (
      await c.query<LineRow>(
        `select l.*, e.staff_no, e.full_name, s.bank, s.account_enc, s.account_last4, s.updated_by as pay_updated_by,
                q.id as qid_id, q.number_enc as qid_enc, v.id as visa_id, v.number_enc as visa_enc
           from payroll_line l join employee e on e.id = l.employee_id join employee_pay s on s.employee_id = l.employee_id
           ${identity("q", "QID")} ${identity("v", "VISA")}
          where l.org_id = $1 and l.payroll_id = $2 order by lower(e.staff_no)`,
        [t.orgId, id],
      )
    ).rows;
    const open = (enc: Buffer, aad: string) => this.crypto.decrypt(t.orgId, "payroll", enc, aad).toString("utf8");
    const number = (docId: string | null, enc: Buffer | null) => (docId && enc ? this.crypto.decrypt(t.orgId, "doc-number", enc, docId).toString("utf8") : null);
    const paid = lines.filter((l) => l.included);
    const records: WpsRecord[] = paid.map((l) => ({
      ref: l.employee_id, name: l.full_name, qid: number(l.qid_id, l.qid_enc), visa: number(l.visa_id, l.visa_enc), bank: l.bank, account: open(l.account_enc, `employee:${l.employee_id}`),
      days: l.days, basic: l.basic, housing: l.housing, food: l.food, transport: l.transport, overtime: l.overtime, overtimeHours: l.overtime_hours,
      otherIncome: l.other_income, deductions: l.deductions, deductionCode: l.deduction_code, paymentType: l.payment_type, notes: l.notes,
    }));
    const employer: WpsEmployer = {
      employerEid: e?.employer_eid ?? "", payerEid: e?.payer_eid ?? "", payerBank: e?.payer_bank ?? "", payerIban: e ? open(e.iban_enc, `employer:${t.orgId}`) : "", month: p.month,
    };
    return {
      month: p.month, lines, employer, records,
      issues: e ? checkWps(employer, records) : [{ ref: null, level: "error" as const, code: "no_employer" }],
      total: records.reduce((sum, r) => sum + wpsNet(r), 0),
      // Keyed, so it says nothing about the accounts and numbers inside.
      fingerprint: this.crypto.sign(`payroll:${JSON.stringify([id, employer, records])}`),
      // Whoever entered an amount or a bank account here cannot also approve it.
      ownWork: p.editors.includes(t.userId) || e?.updated_by === t.userId || paid.some((l) => l.pay_updated_by === t.userId),
    };
  }

  @Get("payrolls/:payrollId")
  @RequirePermission("payroll.read")
  @ApiDoc({ tag: "payroll", summary: "One payroll: amounts, problems and file history (audited)", responses: { 200: { description: "OK", schema: payrollSchema }, 404: err("Not found") } })
  async get(@Req() req: AppRequest, @Param("payrollId") payrollId: string) {
    const t = requireTenant(req);
    const id = pathId(payrollId);
    const { p, missing, files } = await this.db.run(t, async (c) => {
      const p = await this.read(c, t, id);
      const missing = await c.query(
        `select e.id as "employeeId", e.staff_no as "staffNo", e.full_name as "fullName" from employee e
          where ${EMPLOYED} and not exists (select 1 from payroll_line l where l.payroll_id = $3 and l.employee_id = e.id) order by lower(e.staff_no)`,
        [t.orgId, p.month, id],
      );
      const files = await c.query<FileRow>(
        `select f.id, f.file_name, f.records, f.total, coalesce(u.display_name, '') as approved_by, f.approved_at, f.downloaded_at, f.withdrawn_at
           from payroll_file f left join app_user u on u.id = f.approved_by where f.org_id = $1 and f.payroll_id = $2 order by f.approved_at desc`,
        [t.orgId, id],
      );
      return { p, missing: missing.rows, files: files.rows };
    });
    await this.record(req, "payroll.read", "payroll", id);
    const approved = files.some((f) => !f.withdrawn_at);
    return {
      id, month: p.month, approved, fingerprint: p.fingerprint, total: qar(p.total), downloadsEnabled: this.exports.enabled,
      canApprove: !approved && !p.ownWork && t.permissions.has("payroll.approve") && !p.issues.some((i) => i.level === "error"),
      lines: p.lines.map((l) => ({
        employeeId: l.employee_id, staffNo: l.staff_no, fullName: l.full_name, accountMasked: `${l.bank} ${masked(l.account_last4)}`, included: l.included, days: l.days,
        basic: qar(l.basic), housing: qar(l.housing), food: qar(l.food), transport: qar(l.transport), overtime: qar(l.overtime), overtimeHours: l.overtime_hours / 100,
        otherIncome: qar(l.other_income), deductions: qar(l.deductions), deductionCode: l.deduction_code, paymentType: l.payment_type, notes: l.notes,
        net: qar(wpsNet({ ...l, otherIncome: l.other_income })),
      })),
      missing,
      issues: p.issues.map((i) => ({ employeeId: i.ref, level: i.level, code: i.code })),
      files: files.map((f) => ({
        id: f.id, fileName: f.file_name, records: f.records, total: qar(Number(f.total)), approvedBy: f.approved_by,
        approvedAt: f.approved_at.toISOString(), downloadedAt: f.downloaded_at?.toISOString() ?? null, withdrawnAt: f.withdrawn_at?.toISOString() ?? null,
      })),
    };
  }

  @Patch("payrolls/:payrollId/lines/:employeeId")
  @RequirePermission("payroll.write")
  @ApiDoc({
    tag: "payroll",
    summary: "Set one employee's amounts for the month (all fields)",
    body: payrollLinePatchSchema,
    responses: { 200: { description: "Saved", schema: okSchema }, 400: err("Invalid body"), 404: err("Not found"), 409: err("payroll_approved") },
  })
  async setLine(@Req() req: AppRequest, @Param("payrollId") payrollId: string, @Param("employeeId") employeeId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const [id, emp] = [pathId(payrollId), pathId(employeeId)];
    const b = parseInput(payrollLinePatchSchema, body);
    await this.db.run(t, async (c) => {
      await this.editable(c, t, id);
      const r = await c.query(
        `update payroll_line set included = $4, days = $5, basic = $6, housing = $7, food = $8, transport = $9, overtime = $10, overtime_hours = $11, other_income = $12,
                deductions = $13, deduction_code = $14, payment_type = $15, notes = $16 where org_id = $1 and payroll_id = $2 and employee_id = $3`,
        [
          t.orgId, id, emp, b.included, b.days, dirhams(b.basic), dirhams(b.housing), dirhams(b.food), dirhams(b.transport), dirhams(b.overtime),
          Math.round(b.overtimeHours * 100), dirhams(b.otherIncome), dirhams(b.deductions), b.deductionCode, b.paymentType, b.notes || null,
        ],
      );
      if (!r.rowCount) throw new NotFoundException({ error: "not_found" });
    });
    await this.record(req, "payroll.line_update", "employee", emp);
    return { ok: true };
  }

  @Post("payrolls/:payrollId/approve")
  @HttpCode(200)
  @RequirePermission("payroll.approve")
  @ApiDoc({
    tag: "payroll",
    summary: "Approve a payroll and create its WPS file",
    description: "`fingerprint` is the one the approver was shown: if anything in the file changed since, nothing is approved. People who entered the payroll cannot approve it.",
    body: payrollApproveSchema,
    responses: { 200: { description: "Approved", schema: idSchema }, 403: err("own_payroll"), 404: err("Not found"), 409: err("payroll_approved, payroll_changed, payroll_has_errors or try_again") },
  })
  async approve(@Req() req: AppRequest, @Param("payrollId") payrollId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(payrollId);
    const { fingerprint } = parseInput(payrollApproveSchema, body);
    const fileId = uuidv7();
    await this.db
      .run(t, async (c) => {
        const p = await this.read(c, t, id, true);
        if (p.ownWork) throw new ForbiddenException({ error: "own_payroll" });
        if (p.fingerprint !== fingerprint) throw new ConflictException({ error: "payroll_changed" });
        if (p.issues.some((i) => i.level === "error")) throw new ConflictException({ error: "payroll_has_errors" });
        const at = new Date(clock.now().getTime() + 3 * 3_600_000).toISOString().slice(0, 16); // Qatar is UTC+3 all year
        const f = buildSif(p.employer, p.records, at);
        await c.query(
          "insert into payroll_file (id, payroll_id, org_id, file_name, content_enc, records, total, approved_by) values ($1, $2, $3, $4, $5, $6, $7, $8)",
          [fileId, id, t.orgId, f.fileName, this.crypto.encrypt(t.orgId, "payroll", Buffer.from(f.content, "utf8"), `file:${fileId}`), p.records.length, p.total, t.userId],
        );
      })
      .catch((e: { code?: string; constraint?: string }) => {
        // try_again: the name holds the minute, and a withdrawn file already used this one.
        if (e.code === "23505") throw new ConflictException({ error: e.constraint === "payroll_file_current" ? "payroll_approved" : "try_again" });
        throw e;
      });
    await this.record(req, "payroll.approve", "payroll", id);
    return { id: fileId };
  }

  @Post("payrolls/:payrollId/reopen")
  @HttpCode(200)
  @RequirePermission("payroll.approve")
  @ApiDoc({ tag: "payroll", summary: "Withdraw the approval so the payroll can be corrected (the old file stays in the history)", responses: { 200: { description: "Reopened", schema: okSchema }, 404: err("Not found or not approved") } })
  async reopen(@Req() req: AppRequest, @Param("payrollId") payrollId: string) {
    const t = requireTenant(req);
    const id = pathId(payrollId);
    const r = await this.db.run(t, (c) =>
      c.query("update payroll_file set withdrawn_at = now(), withdrawn_by = $3 where org_id = $1 and payroll_id = $2 and withdrawn_at is null", [t.orgId, id, t.userId]),
    );
    if (!r.rowCount) throw new NotFoundException({ error: "not_found" });
    await this.record(req, "payroll.reopen", "payroll", id);
    return { ok: true };
  }

  @Get("payrolls/:payrollId/file")
  @RequirePermission("payroll.approve")
  @ApiDoc({
    tag: "payroll",
    summary: "Download the approved WPS file (audited; off in production)",
    description: "Contains Qatar IDs and bank accounts. No bank has accepted a file made by this software yet.",
    responses: { 200: { description: "SIF version 1, UTF-8 CSV", contentType: "text/csv" }, 403: err("wps_export_disabled"), 404: err("Not found or not approved") },
  })
  async file(@Req() req: AppRequest, @Param("payrollId") payrollId: string, @Res({ passthrough: true }) res: { setHeader(k: string, v: string): void }) {
    const t = requireTenant(req);
    const id = pathId(payrollId);
    if (!this.exports.enabled) throw new ForbiddenException({ error: "wps_export_disabled" });
    const f = await this.db.run(t, async (c) =>
      (
        await c.query<{ id: string; file_name: string; content_enc: Buffer }>(
          "update payroll_file set downloaded_at = coalesce(downloaded_at, now()) where org_id = $1 and payroll_id = $2 and withdrawn_at is null returning id, file_name, content_enc",
          [t.orgId, id],
        )
      ).rows[0],
    );
    if (!f) throw new NotFoundException({ error: "not_found" });
    await this.record(req, "payroll.download", "payroll", id);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${f.file_name}"`);
    return this.crypto.decrypt(t.orgId, "payroll", f.content_enc, `file:${f.id}`).toString("utf8");
  }
}
