import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post, Req, ServiceUnavailableException, UseGuards } from "@nestjs/common";
import { errorResponseSchema } from "@saqrih/validation";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { AuthOnly, PermissionGuard, Public, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireAuth, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";
import { FieldCrypto } from "../platform/crypto";
import { BlobStore } from "../platform/providers";

const err = (description: string) => ({ description, schema: errorResponseSchema });
export const RELATIONSHIPS = ["self", "spouse", "child", "parent", "sibling", "other"] as const;
const signupSchema = z.object({ email: z.string().trim().email().max(254), name: z.string().trim().min(1).max(120), ref: z.string().trim().regex(/^[A-Za-z0-9]{8}$/).optional() }).strict();
const signupResultSchema = z.object({ outcome: z.enum(["check_email"]) });
const openResultSchema = z.object({ orgId: z.string().uuid() });
const personCreateSchema = z.object({
  fullName: z.string().trim().min(1).max(200),
  relationship: z.enum(RELATIONSHIPS),
  nationality: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).optional(),
}).strict();
const personSchema = z.object({
  id: z.string().uuid(), fullName: z.string(), relationship: z.enum(RELATIONSHIPS), nationality: z.string().nullable(),
  documents: z.number().int(), nextExpiry: z.object({ type: z.string(), expiresOn: z.string(), documentId: z.string().uuid() }).nullable(),
});
const peopleSchema = z.object({ items: z.array(personSchema) });
const exportDocSchema = z.object({
  type: z.string(), typeName: z.string(), number: z.string().nullable(), issuedOn: z.string().nullable(), expiresOn: z.string().nullable(),
  issuingAuthority: z.string().nullable(), archived: z.boolean(),
  files: z.array(z.object({ fileName: z.string().nullable(), contentType: z.string(), sizeBytes: z.number().int(), uploadedAt: z.string() })),
});
const exportSchema = z.object({
  format: z.literal("saqrih-one-personal-export/1"), exportedAt: z.string(), space: z.object({ name: z.string(), createdAt: z.string() }),
  people: z.array(z.object({ fullName: z.string(), relationship: z.enum(RELATIONSHIPS), nationality: z.string().nullable(), documents: z.array(exportDocSchema) })),
  otherDocuments: z.array(exportDocSchema),
  employmentRecords: z.array(z.record(z.string(), z.unknown())),
});

/** M16.1: anyone can open a free personal space; inside it, the people of one family and their documents. */
@Controller()
export class PersonalSignupController {
  constructor(private readonly db: DbService) {}

  /** The same answer whether or not the address has an account, so the page cannot be used to find out who has one. */
  @Public()
  @Post("signup/personal")
  @HttpCode(200)
  @ApiDoc({ tag: "personal", summary: "Open a free personal account: an email with a set-up link follows", body: signupSchema, responses: { 200: { description: "OK", schema: signupResultSchema }, 503: err("busy") } })
  async signup(@Body() body: unknown) {
    const input = parseInput(signupSchema, body);
    const r = await this.db.run({ userId: "", orgId: null }, async (c) =>
      {
        const out = (await c.query<{ r: string }>("select app_personal_signup($1, $2, $3, $4) as r", [uuidv7(), uuidv7(), input.email, input.name])).rows[0]!.r;
        // M17.2: a sign-up through someone's referral link. Same answer either way.
        if (out === "queued" && input.ref) await c.query("select app_personal_signup_referral($1, $2)", [input.email, input.ref]);
        return out;
      });
    if (r === "busy") throw new ServiceUnavailableException({ error: "busy" });
    return { outcome: "check_email" as const };
  }

  /** Someone already signed in (an employee, an HR manager) opens their own personal space. */
  @Post("me/personal")
  @AuthOnly()
  @HttpCode(200)
  @ApiDoc({ tag: "personal", summary: "Open (or find) the signed-in person's own personal space", responses: { 200: { description: "OK", schema: openResultSchema } } })
  async open(@Req() req: AppRequest) {
    const auth = requireAuth(req);
    const orgId = await this.db.run({ userId: auth.userId, orgId: null }, async (c) =>
      (await c.query<{ id: string }>("select app_personal_open($1, $2) as id", [uuidv7(), uuidv7()])).rows[0]!.id);
    return { orgId };
  }
}

@Controller("orgs/:orgId/family")
@UseGuards(TenantGuard, PermissionGuard)
export class FamilyController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission("employee.read")
  @ApiDoc({ tag: "personal", summary: "The people in a personal space, with their next document expiry", responses: { 200: { description: "OK", schema: peopleSchema } } })
  async list(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) => (
      await c.query<{ id: string; full_name: string; relationship: (typeof RELATIONSHIPS)[number]; nationality: string | null; documents: number; next_type: string | null; next_on: string | null; next_id: string | null }>(
        `select e.id, e.full_name, f.relationship, e.nationality,
                (select count(*)::int from document d where d.employee_id = e.id) as documents,
                n.type as next_type, n.expires_on::text as next_on, n.id as next_id
           from family_member f join employee e on e.id = f.employee_id
           left join lateral (select d.id, dt.code as type, d.expires_on from document d join document_type dt on dt.id = d.type_id
                               where d.employee_id = e.id and d.expires_on is not null and d.archived_at is null
                               order by d.expires_on limit 1) n on true
          where f.org_id = $1 order by f.relationship <> 'self', e.full_name`, [t.orgId])
    ).rows);
    return {
      items: rows.map((r) => ({
        id: r.id, fullName: r.full_name, relationship: r.relationship, nationality: r.nationality, documents: r.documents,
        nextExpiry: r.next_on && r.next_type && r.next_id ? { type: r.next_type, expiresOn: r.next_on, documentId: r.next_id } : null,
      })),
    };
  }

  @Post()
  @RequirePermission("employee.write")
  @ApiDoc({ tag: "personal", summary: "Add a person (yourself, your spouse, a child...)", body: personCreateSchema, responses: { 201: { description: "Created", schema: z.object({ id: z.string().uuid() }) }, 409: err("people_limit, self_exists"), 400: err("not_personal") } })
  async add(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const input = parseInput(personCreateSchema, body);
    const id = uuidv7();
    await this.db.run(t, async (c) => {
      // Companies keep employees, not families.
      const kind = (await c.query<{ kind: string }>("select kind from organisation where id = $1", [t.orgId])).rows[0]?.kind;
      if (kind !== "personal") throw new BadRequestException({ error: "not_personal" });
      await c.query("insert into employee (id, org_id, staff_no, full_name, nationality, status) values ($1, $2, $3, $4, $5, 'active')",
        [id, t.orgId, `P-${id.slice(-12)}`, input.fullName, input.nationality ?? null]);
      await c.query("insert into family_member (employee_id, org_id, relationship) values ($1, $2, $3)", [id, t.orgId, input.relationship]);
    }).catch((e: { code?: string; constraint?: string }) => {
      if (e.code === "23505" && e.constraint === "family_member_one_self") throw new ConflictException({ error: "self_exists" });
      throw e;
    });
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: "family.add", resourceType: "employee", resourceId: id, outcome: "allowed", requestId: t.requestId });
    return { id };
  }

  @Delete(":id")
  @RequirePermission("employee.write")
  @HttpCode(200)
  @ApiDoc({ tag: "personal", summary: "Remove a person from a personal space. Their documents must be removed first", responses: { 200: { description: "OK", schema: z.object({ ok: z.boolean() }) }, 404: err("not_found"), 409: err("has_documents") } })
  async remove(@Req() req: AppRequest, @Param("id") raw: string) {
    const t = requireTenant(req);
    const id = pathId(raw);
    const r = await this.db.run(t, async (c) => {
      const p = await c.query<{ docs: number }>(
        "select (select count(*)::int from document d where d.employee_id = f.employee_id) as docs from family_member f where f.employee_id = $1 and f.org_id = $2",
        [id, t.orgId],
      );
      if (!p.rowCount) return "not_found";
      if (p.rows[0]!.docs > 0) return "has_documents";
      await c.query("delete from employee where id = $1 and org_id = $2", [id, t.orgId]);
      return "ok";
    });
    if (r === "not_found") throw new NotFoundException({ error: "not_found" });
    if (r === "has_documents") throw new ConflictException({ error: "has_documents" });
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: "family.remove", resourceType: "employee", resourceId: id, outcome: "allowed", requestId: t.requestId });
    return { ok: true };
  }
}

const deleteSchema = z.object({ confirm: z.literal(true) }).strict();

/** M16.2: the owner of a personal space takes a copy of everything in it, or deletes it for good. */
@Controller("orgs/:orgId/personal")
@UseGuards(TenantGuard, PermissionGuard)
export class PersonalDataController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly store: BlobStore,
  ) {}

  /** Everything in the space, readable without Saqrih One: the people, their documents with full numbers, and the files' details. */
  @Get("export")
  @RequirePermission("personal.manage")
  @ApiDoc({ tag: "personal", summary: "A copy of everything in a personal space (JSON; audited)", responses: { 200: { description: "OK", schema: exportSchema } } })
  async export(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const data = await this.db.run(t, async (c) => {
      const space = (await c.query<{ legal_name: string; created_at: Date }>("select legal_name, created_at from organisation where id = $1", [t.orgId])).rows[0]!;
      const people = (await c.query<{ id: string; full_name: string; relationship: string; nationality: string | null }>(
        "select e.id, e.full_name, f.relationship, e.nationality from family_member f join employee e on e.id = f.employee_id where f.org_id = $1 order by f.relationship <> 'self', e.full_name",
        [t.orgId])).rows;
      const docs = (await c.query<{ id: string; employee_id: string | null; code: string; name: string; number_enc: Buffer | null; issued_on: string | null; expires_on: string | null; issuing_authority: string | null; archived: boolean }>(
        `select d.id, d.employee_id, dt.code, dt.name, d.number_enc, d.issued_on::text, d.expires_on::text, d.issuing_authority, d.archived_at is not null as archived
           from document d join document_type dt on dt.id = d.type_id where d.org_id = $1 order by d.expires_on nulls last, d.id`, [t.orgId])).rows;
      const files = (await c.query<{ document_id: string; file_name: string | null; content_type: string; size_bytes: number; created_at: Date }>(
        "select document_id, file_name, content_type, size_bytes, created_at from attachment where org_id = $1 and document_id is not null order by created_at", [t.orgId])).rows;
      const employment = (await c.query<Record<string, unknown>>(
        `select employer_name as employer, employee_name as "employeeName", job_title as "jobTitle", joined_on::text as "joinedOn", left_on::text as "leftOn",
                ended_how as "endedHow", documents, payslips from employment_record where user_id = app_current_user() order by left_on desc nulls last`)).rows;
      return { space, people, docs, files, employment };
    });
    const doc = (d: (typeof data.docs)[number]) => ({
      type: d.code, typeName: d.name,
      number: d.number_enc ? this.crypto.decrypt(t.orgId, "doc-number", d.number_enc, d.id).toString("utf8") : null,
      issuedOn: d.issued_on, expiresOn: d.expires_on, issuingAuthority: d.issuing_authority, archived: d.archived,
      files: data.files.filter((f) => f.document_id === d.id).map((f) => ({ fileName: f.file_name, contentType: f.content_type, sizeBytes: f.size_bytes, uploadedAt: f.created_at.toISOString() })),
    });
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: "personal.export", resourceType: "organisation", resourceId: t.orgId, outcome: "allowed", requestId: t.requestId });
    return {
      format: "saqrih-one-personal-export/1",
      exportedAt: new Date().toISOString(),
      space: { name: data.space.legal_name, createdAt: data.space.created_at.toISOString() },
      people: data.people.map((p) => ({
        fullName: p.full_name, relationship: p.relationship, nationality: p.nationality,
        documents: data.docs.filter((d) => d.employee_id === p.id).map(doc),
      })),
      otherDocuments: data.docs.filter((d) => !d.employee_id).map(doc),
      employmentRecords: data.employment, // payslip amounts in dirhams (1/100 QAR), as kept
    };
  }

  /** Deletes the space and everything in it. There is no undo: the request must say so. */
  @Delete()
  @RequirePermission("personal.manage")
  @HttpCode(200)
  @ApiDoc({ tag: "personal", summary: "Delete a personal space and everything in it, for good", body: deleteSchema, responses: { 200: { description: "OK", schema: z.object({ ok: z.boolean() }) }, 400: err("not_personal") } })
  async remove(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    parseInput(deleteSchema, body);
    const keys = await this.db.run(t, async (c) =>
      (await c.query<{ storage_key: string }>("select storage_key from app_personal_delete($1)", [t.orgId])).rows.map((r) => r.storage_key),
    ).catch((e: { message?: string }) => {
      if (e.message === "saqrih:not_personal") throw new BadRequestException({ error: "not_personal" });
      throw e;
    });
    // After the commit: a file whose removal fails is unreadable anyway, as its key belonged to the deleted space.
    for (const k of keys) await this.store.delete(k).catch(() => undefined);
    await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: "personal.delete", resourceType: "organisation", resourceId: t.orgId, outcome: "allowed", requestId: t.requestId });
    return { ok: true };
  }
}
