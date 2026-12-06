import { createHash, randomInt } from "node:crypto";
import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post, Req, UseGuards } from "@nestjs/common";
import { errorResponseSchema } from "@saqrih/validation";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { AuthOnly, PermissionGuard, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireAuth, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";
import { FieldCrypto } from "../platform/crypto";

// M16.3: employer linking (master prompt §14). Codes are 12 characters from an alphabet without look-alikes
// (60 bits), valid for 7 days, used once, and only from companies Saqrih has verified.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32
const VALID_DAYS = 7;
const err = (description: string) => ({ description, schema: errorResponseSchema });
/** Upper case, look-alikes folded (O→0, I/L→1), spaces and dashes ignored. */
export const normaliseCode = (raw: string) => raw.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
const hashOf = (code: string) => createHash("sha256").update(`employer-link:${code}`).digest();
const show = (code: string) => code.match(/.{4}/g)!.join("-");
const codeSchema = z.object({ code: z.string().trim().min(1).max(40) }).strict();
const codeStatusSchema = z.object({ code: z.string().nullable(), expiresAt: z.string().nullable() });
const previewSchema = z.object({ company: z.string(), employeeName: z.string(), expiresAt: z.string() });

function parseCode(body: unknown): Buffer {
  const code = normaliseCode(parseInput(codeSchema, body).code);
  if (!/^[0-9A-HJKMNP-TV-Z]{12}$/.test(code)) throw new BadRequestException({ error: "invalid_code" });
  return hashOf(code);
}
const sqlError = (e: { message?: string }) => {
  const m = /^saqrih:(too_many_attempts|already_linked|already_member)$/.exec(e.message ?? "");
  if (m?.[1] === "too_many_attempts") return new ConflictException({ error: "too_many_attempts" });
  if (m) return new ConflictException({ error: m[1] });
  return e;
};

/** The company side: HR creates, reads out and cancels an employee's link code. */
@Controller("orgs/:orgId/employees/:employeeId/link-code")
@UseGuards(TenantGuard, PermissionGuard)
export class EmployeeLinkCodeController {
  constructor(private readonly db: DbService, private readonly audit: AuditService, private readonly crypto: FieldCrypto) {}

  @Get()
  @RequirePermission("employee.write")
  @ApiDoc({ tag: "self-service", summary: "The employee's current link code, if one is waiting", responses: { 200: { description: "OK", schema: codeStatusSchema }, 404: err("not_found") } })
  async get(@Req() req: AppRequest, @Param("employeeId") raw: string) {
    const t = requireTenant(req);
    const id = pathId(raw);
    const row = await this.db.run(t, async (c) => {
      if (!(await c.query("select 1 from employee where org_id = $1 and id = $2", [t.orgId, id])).rowCount) throw new NotFoundException({ error: "not_found" });
      return (await c.query<{ id: string; code_enc: Buffer; expires_at: Date }>("select id, code_enc, expires_at from employer_link_code where org_id = $1 and employee_id = $2 and expires_at > now()", [t.orgId, id])).rows[0];
    });
    return row ? { code: show(this.crypto.decrypt(t.orgId, "link-code", row.code_enc, row.id).toString("utf8")), expiresAt: row.expires_at.toISOString() } : { code: null, expiresAt: null };
  }

  @Post()
  @HttpCode(200)
  @RequirePermission("employee.write")
  @ApiDoc({ tag: "self-service", summary: "Create a one-time link code for this employee (replaces any earlier one; 7 days)", responses: { 200: { description: "OK", schema: codeStatusSchema }, 404: err("not_found"), 409: err("org_not_verified, employee_left or already_linked") } })
  async create(@Req() req: AppRequest, @Param("employeeId") raw: string) {
    const t = requireTenant(req);
    const id = pathId(raw);
    const code = Array.from({ length: 12 }, () => ALPHABET[randomInt(32)]).join("");
    const rowId = uuidv7();
    const expiresAt = await this.db.run(t, async (c) => {
      const o = (await c.query<{ kind: string; verified: boolean }>("select kind, verified_at is not null as verified from organisation where id = $1", [t.orgId])).rows[0]!;
      if (o.kind !== "company" || !o.verified) throw new ConflictException({ error: "org_not_verified" });
      const e = (await c.query<{ status: string; user_id: string | null }>("select status, user_id from employee where org_id = $1 and id = $2 for update", [t.orgId, id])).rows[0];
      if (!e) throw new NotFoundException({ error: "not_found" });
      if (e.status === "left") throw new ConflictException({ error: "employee_left" });
      if (e.user_id) throw new ConflictException({ error: "already_linked" });
      await c.query("delete from employer_link_code where org_id = $1 and employee_id = $2", [t.orgId, id]);
      return (await c.query<{ expires_at: Date }>(
        `insert into employer_link_code (id, org_id, employee_id, code_hash, code_enc, expires_at, created_by)
         values ($1, $2, $3, $4, $5, now() + make_interval(days => $6), $7) returning expires_at`,
        [rowId, t.orgId, id, hashOf(code), this.crypto.encrypt(t.orgId, "link-code", Buffer.from(code), rowId), VALID_DAYS, t.userId])).rows[0]!.expires_at;
    });
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: "employee.link_code", resourceType: "employee", resourceId: id, outcome: "allowed", requestId: t.requestId });
    return { code: show(code), expiresAt: expiresAt.toISOString() };
  }

  @Delete()
  @HttpCode(200)
  @RequirePermission("employee.write")
  @ApiDoc({ tag: "self-service", summary: "Cancel the employee's link code", responses: { 200: { description: "OK", schema: z.object({ ok: z.boolean() }) } } })
  async cancel(@Req() req: AppRequest, @Param("employeeId") raw: string) {
    const t = requireTenant(req);
    const id = pathId(raw);
    await this.db.run(t, (c) => c.query("delete from employer_link_code where org_id = $1 and employee_id = $2", [t.orgId, id]));
    return { ok: true };
  }
}

/** The person's side: see who is asking, accept, and end a link. */
@Controller("me/employer-links")
export class EmployerLinkController {
  constructor(private readonly db: DbService, private readonly audit: AuditService) {}

  @Post("preview")
  @AuthOnly()
  @HttpCode(200)
  @ApiDoc({ tag: "self-service", summary: "Which company a link code is from, before accepting (wrong codes: 10 an hour)", body: codeSchema, responses: { 200: { description: "OK", schema: previewSchema }, 400: err("invalid_code"), 404: err("not_found"), 409: err("too_many_attempts") } })
  async preview(@Req() req: AppRequest, @Body() body: unknown) {
    const auth = requireAuth(req);
    const hash = parseCode(body);
    const row = await this.db.run({ userId: auth.userId, orgId: null }, async (c) =>
      (await c.query<{ legal_name: string; employee_name: string; expires_at: Date }>("select legal_name, employee_name, expires_at from app_employer_link_find($1)", [hash])).rows[0],
    ).catch((e) => { throw sqlError(e); });
    if (!row) throw new NotFoundException({ error: "not_found" });
    return { company: row.legal_name, employeeName: row.employee_name, expiresAt: row.expires_at.toISOString() };
  }

  @Post()
  @AuthOnly()
  @HttpCode(200)
  @ApiDoc({ tag: "self-service", summary: "Accept a link code: become that company's self-service member for your employee record", body: codeSchema, responses: { 200: { description: "OK", schema: z.object({ orgId: z.string().uuid() }) }, 400: err("invalid_code"), 404: err("not_found"), 409: err("too_many_attempts, already_linked or already_member") } })
  async accept(@Req() req: AppRequest, @Body() body: unknown) {
    const auth = requireAuth(req);
    const hash = parseCode(body);
    const orgId = await this.db.run({ userId: auth.userId, orgId: null }, async (c) =>
      (await c.query<{ org: string | null }>("select app_employer_link_accept($1, $2) as org", [hash, uuidv7()])).rows[0]!.org,
    ).catch((e) => { throw sqlError(e); });
    if (!orgId) throw new NotFoundException({ error: "not_found" });
    await this.audit.record({ actorUserId: auth.userId, orgId, action: "employee.link_accept", resourceType: "organisation", resourceId: orgId, outcome: "allowed", requestId: req.requestId });
    return { orgId };
  }

  @Delete(":orgId")
  @AuthOnly()
  @HttpCode(200)
  @ApiDoc({ tag: "self-service", summary: "End your link with an employer. Your account and personal space stay; the employer keeps its records", responses: { 200: { description: "OK", schema: z.object({ ok: z.boolean() }) }, 404: err("not_found") } })
  async end(@Req() req: AppRequest, @Param("orgId") raw: string) {
    const auth = requireAuth(req);
    const orgId = pathId(raw);
    const ok = await this.db.run({ userId: auth.userId, orgId: null }, async (c) =>
      (await c.query<{ ok: boolean }>("select app_employer_link_end($1) as ok", [orgId])).rows[0]!.ok);
    if (!ok) throw new NotFoundException({ error: "not_found" });
    await this.audit.record({ actorUserId: auth.userId, orgId, action: "employee.link_end", resourceType: "organisation", resourceId: orgId, outcome: "allowed", requestId: req.requestId });
    return { ok: true };
  }
}
