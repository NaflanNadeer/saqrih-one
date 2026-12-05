import { createHash } from "node:crypto";
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  PayloadTooLargeException,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
  UseGuards,
} from "@nestjs/common";
import { ATTACHMENT_MAX_BYTES, DUE_WINDOW_DAYS, type ExpiryStatus } from "@saqrih/types";
import {
  attachmentSchema,
  documentCreateSchema,
  documentListQuerySchema,
  documentPageSchema,
  documentPatchSchema,
  documentSchema,
  documentTypeSchema,
  downloadLinkSchema,
  errorResponseSchema,
  reminderSchema,
} from "@saqrih/validation";
import type { PoolClient } from "pg";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { PermissionGuard, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireTenant } from "../http/request";
import { cleanFileName } from "../http/filename";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";
import { FieldCrypto, last4 } from "../platform/crypto";
import { BlobStore, sniffAttachmentType } from "../platform/providers";
import { daysBetween, enqueue, qatarToday } from "../worker/queue";

const err = (description: string) => ({ description, schema: errorResponseSchema });

export const ATTACHMENT_CONTENT_TYPES = ["application/pdf", "image/jpeg", "image/png"];
export const DOWNLOAD_LINK_SECONDS = 300;

export interface DocRow {
  id: string;
  type_id: string;
  type_code: string;
  subject: "employee" | "organisation";
  employee_id: string | null;
  staff_no: string | null;
  full_name: string | null;
  number_last4: string | null;
  issued_on: string | null;
  expires_on: string | null;
  issuing_authority: string | null;
  source: "employer" | "agency" | "self";
  archived_at: Date | null;
  version: number;
  updated_at: Date;
}

export const DOC_SELECT = `select d.id, d.type_id, t.code as type_code, t.subject, d.employee_id, e.staff_no, e.full_name,
       d.number_last4, d.issued_on, d.expires_on, d.issuing_authority, d.source, d.archived_at, d.version, d.updated_at
  from document d
  join document_type t on t.id = d.type_id
  left join employee e on e.id = d.employee_id and e.org_id = d.org_id`;

export function expiryOf(expiresOn: string | null, today: string): { status: ExpiryStatus; daysLeft: number | null } {
  if (!expiresOn) return { status: "none", daysLeft: null };
  const daysLeft = daysBetween(today, expiresOn);
  return { status: daysLeft < 0 ? "expired" : daysLeft <= DUE_WINDOW_DAYS ? "due" : "valid", daysLeft };
}

export function toDocument(r: DocRow, today: string) {
  return {
    id: r.id,
    typeId: r.type_id,
    typeCode: r.type_code,
    subject: r.subject,
    employeeId: r.employee_id,
    employeeStaffNo: r.staff_no,
    employeeName: r.full_name,
    numberMasked: r.number_last4 ? `•••• ${r.number_last4}` : null,
    issuedOn: r.issued_on,
    expiresOn: r.expires_on,
    issuingAuthority: r.issuing_authority,
    source: r.source,
    expiry: expiryOf(r.expires_on, today),
    archived: r.archived_at !== null,
    version: r.version,
    updatedAt: r.updated_at.toISOString(),
  };
}

/** Postgres constraint errors → client errors, never echoing a value. */
function mapDocumentDbError(e: unknown): never {
  const x = e as { code?: string; constraint?: string };
  if (x.code === "23505" && x.constraint === "document_number_unique") throw new ConflictException({ error: "duplicate_number" });
  if (x.code === "23503") {
    const field = x.constraint?.includes("employee") ? "employeeId" : "typeId";
    throw new BadRequestException({ error: "invalid_body", fields: [field] });
  }
  if (x.code === "23514") {
    const field = x.constraint === "document_subject_check" ? "employeeId" : x.constraint === "document_number_check" ? "number" : "expiresOn";
    throw new BadRequestException({ error: "invalid_body", fields: [field] });
  }
  throw e;
}

const encodeCursor = (expires: string, id: string) => Buffer.from(`${expires}|${id}`, "utf8").toString("base64url");
function decodeCursor(c: string): [string, string] {
  const [d, id] = Buffer.from(c, "base64url").toString("utf8").split("|");
  if (!d || !id || !/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^[0-9a-f-]{36}$/.test(id)) throw new BadRequestException({ error: "invalid_query", fields: ["after"] });
  return [d, id];
}


@Controller("orgs/:orgId")
@UseGuards(TenantGuard, PermissionGuard)
export class DocumentsController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly store: BlobStore,
  ) {}

  private async loadDoc(c: PoolClient, orgId: string, id: string, lock = false): Promise<DocRow> {
    const r = await c.query<DocRow>(`${DOC_SELECT} where d.org_id = $1 and d.id = $2${lock ? " for update of d" : ""}`, [orgId, id]);
    const row = r.rows[0];
    if (!row) throw new NotFoundException({ error: "not_found" });
    return row;
  }

  private encryptNumber(orgId: string, docId: string, number: string) {
    return {
      enc: this.crypto.encrypt(orgId, "doc-number", Buffer.from(number, "utf8"), docId),
      index: this.crypto.blindIndex(orgId, number),
      last4: last4(number),
    };
  }

  // -------------------------------------------------------------------------
  @Get("document-types")
  @RequirePermission("document.read")
  @ApiDoc({
    tag: "documents",
    summary: "Document types available to this organisation (built-in and its own)",
    responses: { 200: { description: "OK", schema: z.object({ items: z.array(documentTypeSchema) }) } },
  })
  async types(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) =>
      (
        await c.query<{ id: string; code: string; name: string; subject: "employee" | "organisation"; has_number: boolean; reminder_offsets: number[]; built_in: boolean }>(
          "select id, code, name, subject, has_number, reminder_offsets, built_in from document_type order by subject, name",
        )
      ).rows,
    );
    return {
      items: rows.map((r) => ({ id: r.id, code: r.code, name: r.name, subject: r.subject, hasNumber: r.has_number, reminderOffsets: r.reminder_offsets, builtIn: r.built_in })),
    };
  }

  // -------------------------------------------------------------------------
  @Get("documents")
  @RequirePermission("document.read")
  @ApiDoc({
    tag: "documents",
    summary: "List documents, soonest expiry first (numbers masked; audited)",
    description: `expiry: expired (before today), due (within ${DUE_WINDOW_DAYS} days), valid (later). "Today" is the Qatar date. Archived documents are excluded.`,
    query: documentListQuerySchema,
    responses: { 200: { description: "A page of documents", schema: documentPageSchema }, 400: err("Invalid query") },
  })
  async list(@Req() req: AppRequest, @Query() query: unknown) {
    const t = requireTenant(req);
    const q = parseInput(documentListQuerySchema, query, "invalid_query");
    const today = qatarToday();
    const where = ["d.org_id = $1", "d.archived_at is null"];
    const params: unknown[] = [t.orgId];
    const p = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    if (q.employeeId) where.push(`d.employee_id = ${p(q.employeeId)}`);
    if (q.typeId) where.push(`d.type_id = ${p(q.typeId)}`);
    if (q.expiry === "expired") where.push(`d.expires_on < ${p(today)}::date`);
    if (q.expiry === "due") where.push(`d.expires_on between ${p(today)}::date and ${p(today)}::date + ${DUE_WINDOW_DAYS}`);
    if (q.expiry === "valid") where.push(`d.expires_on > ${p(today)}::date + ${DUE_WINDOW_DAYS}`);
    if (q.after) {
      const [d, id] = decodeCursor(q.after);
      where.push(`(coalesce(d.expires_on, '9999-12-31'::date), d.id) > (${p(d)}::date, ${p(id)}::uuid)`);
    }
    const rows = await this.db.run(t, async (c) =>
      (await c.query<DocRow>(`${DOC_SELECT} where ${where.join(" and ")} order by coalesce(d.expires_on, '9999-12-31'::date), d.id limit ${p(q.limit + 1)}`, params)).rows,
    );
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "document.list", resourceType: "organisation",
      resourceId: t.orgId, outcome: "allowed", requestId: t.requestId,
    });
    return {
      items: page.map((r) => toDocument(r, today)),
      next: rows.length > q.limit && last ? encodeCursor(last.expires_on ?? "9999-12-31", last.id) : null,
    };
  }

  @Get("documents/:documentId")
  @RequirePermission("document.read")
  @ApiDoc({ tag: "documents", summary: "One document (number masked; audited)", responses: { 200: { description: "OK", schema: documentSchema }, 404: err("Not found") } })
  async get(@Req() req: AppRequest, @Param("documentId") documentId: string) {
    const t = requireTenant(req);
    const id = pathId(documentId);
    const row = await this.db.run(t, (c) => this.loadDoc(c, t.orgId, id));
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "document.read", resourceType: "document",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return toDocument(row, qatarToday());
  }

  @Get("documents/:documentId/number")
  @RequirePermission("document.number.read")
  @ApiDoc({
    tag: "documents",
    summary: "Reveal the full document number (C4; audited every time)",
    responses: { 200: { description: "OK", schema: z.object({ number: z.string().nullable() }) }, 404: err("Not found") },
  })
  async number(@Req() req: AppRequest, @Param("documentId") documentId: string) {
    const t = requireTenant(req);
    const id = pathId(documentId);
    const enc = await this.db.run(t, async (c) => {
      const r = await c.query<{ number_enc: Buffer | null }>("select number_enc from document where org_id = $1 and id = $2", [t.orgId, id]);
      if (!r.rows[0]) throw new NotFoundException({ error: "not_found" });
      return r.rows[0].number_enc;
    });
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "document.number_reveal", resourceType: "document",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return { number: enc ? this.crypto.decrypt(t.orgId, "doc-number", enc, id).toString("utf8") : null };
  }

  // -------------------------------------------------------------------------
  @Post("documents")
  @HttpCode(201)
  @RequirePermission("document.write")
  @ApiDoc({
    tag: "documents",
    summary: "Record a document; its reminders are planned in the same transaction",
    description: "employeeId is required for employee document types and must be absent for organisation types. The number is stored encrypted.",
    body: documentCreateSchema,
    responses: { 201: { description: "Created", schema: documentSchema }, 400: err("Invalid body"), 409: err("duplicate_number: same type and number already recorded") },
  })
  async create(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const input = parseInput(documentCreateSchema, body);
    const id = uuidv7();
    const today = qatarToday();
    const num = input.number ? this.encryptNumber(t.orgId, id, input.number) : null;
    const row = await this.db
      .run(t, async (c) => {
        await c.query(
          `insert into document (id, org_id, type_id, employee_id, number_enc, number_index, number_last4, issued_on, expires_on,
                                 issuing_authority, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
          [id, t.orgId, input.typeId, input.employeeId ?? null, num?.enc ?? null, num?.index ?? null, num?.last4 ?? null,
           input.issuedOn ?? null, input.expiresOn ?? null, input.issuingAuthority ?? null, t.userId],
        );
        await c.query("select app_plan_reminders($1, $2)", [id, today]);
        return this.loadDoc(c, t.orgId, id);
      })
      .catch(mapDocumentDbError);
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "document.create", resourceType: "document",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return toDocument(row, today);
  }

  @Patch("documents/:documentId")
  @RequirePermission("document.write")
  @ApiDoc({
    tag: "documents",
    summary: "Update a document (version required); reminders are re-planned, obsolete ones cancelled",
    body: documentPatchSchema,
    responses: {
      200: { description: "Updated", schema: documentSchema },
      400: err("Invalid body"),
      404: err("Not found"),
      409: err("version_conflict, archived or duplicate_number"),
    },
  })
  async update(@Req() req: AppRequest, @Param("documentId") documentId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(documentId);
    const { version, archived, number, ...dates } = parseInput(documentPatchSchema, body);
    const today = qatarToday();
    const row = await this.db
      .run(t, async (c) => {
        const cur = await this.loadDoc(c, t.orgId, id, true);
        if (cur.archived_at) throw new ConflictException({ error: "archived" });
        if (cur.version !== version) throw new ConflictException({ error: "version_conflict" });
        const sets: string[] = [];
        const params: unknown[] = [t.orgId, id, t.userId];
        const set = (col: string, v: unknown) => {
          params.push(v);
          sets.push(`${col} = $${params.length}`);
        };
        if (number !== undefined) {
          const n = number === null ? null : this.encryptNumber(t.orgId, id, number);
          set("number_enc", n?.enc ?? null);
          set("number_index", n?.index ?? null);
          set("number_last4", n?.last4 ?? null);
        }
        if (dates.issuedOn !== undefined) set("issued_on", dates.issuedOn);
        if (dates.expiresOn !== undefined) set("expires_on", dates.expiresOn);
        if (dates.issuingAuthority !== undefined) set("issuing_authority", dates.issuingAuthority);
        if (archived) sets.push("archived_at = now()");
        await c.query(
          `update document set ${[...sets, "version = version + 1", "updated_at = now()", "updated_by = $3"].join(", ")} where org_id = $1 and id = $2`,
          params,
        );
        await c.query("select app_plan_reminders($1, $2)", [id, today]);
        return this.loadDoc(c, t.orgId, id);
      })
      .catch(mapDocumentDbError);
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: archived ? "document.archive" : "document.update", resourceType: "document",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return toDocument(row, today);
  }

  @Get("documents/:documentId/reminders")
  @RequirePermission("document.read")
  @ApiDoc({ tag: "documents", summary: "The document's reminder schedule, including cancelled and sent reminders", responses: { 200: { description: "OK", schema: z.object({ items: z.array(reminderSchema) }) }, 404: err("Not found") } })
  async reminders(@Req() req: AppRequest, @Param("documentId") documentId: string) {
    const t = requireTenant(req);
    const id = pathId(documentId);
    const rows = await this.db.run(t, async (c) => {
      await this.loadDoc(c, t.orgId, id);
      return (
        await c.query<{ id: string; expires_on: string; offset_days: number; due_on: string; due_at: Date; status: string; sent_at: Date | null; recipient_count: number | null; cancel_reason: string | null }>(
          "select id, expires_on, offset_days, due_on, due_at, status, sent_at, recipient_count, cancel_reason from reminder where org_id = $1 and document_id = $2 order by due_at, offset_days desc",
          [t.orgId, id],
        )
      ).rows;
    });
    return {
      items: rows.map((r) => ({
        id: r.id, expiresOn: r.expires_on, offsetDays: r.offset_days, dueOn: r.due_on, dueAt: r.due_at.toISOString(), status: r.status,
        sentAt: r.sent_at?.toISOString() ?? null, recipientCount: r.recipient_count, cancelReason: r.cancel_reason,
      })),
    };
  }

  // -------------------------------------------------------------------------
  @Post("documents/:documentId/attachments")
  @HttpCode(201)
  @RequirePermission("document.write")
  @ApiDoc({
    tag: "documents",
    summary: "Attach a PDF, JPEG or PNG (raw body, max 10 MB); quarantined until the malware scan is clean",
    description: "The file type is decided from the content, not the Content-Type header. The file is encrypted before it is stored.",
    binaryBody: { contentTypes: ATTACHMENT_CONTENT_TYPES, description: "The file" },
    responses: {
      201: { description: "Stored; scanStatus is pending", schema: attachmentSchema },
      404: err("Not found"),
      409: err("archived"),
      413: err("Larger than 10 MB"),
      415: err("unsupported_file_type"),
    },
  })
  async upload(@Req() req: AppRequest, @Param("documentId") documentId: string, @Body() body: unknown, @Headers("x-file-name") fileName?: string) {
    const t = requireTenant(req);
    const docId = pathId(documentId);
    if (this.store.name === "none") throw new ServiceUnavailableException({ error: "uploads_disabled" });
    if (!Buffer.isBuffer(body) || body.length === 0) throw new UnsupportedMediaTypeException({ error: "unsupported_file_type" });
    if (body.length > ATTACHMENT_MAX_BYTES) throw new PayloadTooLargeException({ error: "payload_too_large" });
    const type = sniffAttachmentType(body);
    if (!type) throw new UnsupportedMediaTypeException({ error: "unsupported_file_type" });

    // Existence and tenancy first, so nothing is written to storage for a document we cannot see.
    const doc = await this.db.run(t, (c) => this.loadDoc(c, t.orgId, docId));
    if (doc.archived_at) throw new ConflictException({ error: "archived" });

    const id = uuidv7();
    const key = `org/${t.orgId}/att/${id}`;
    const sha = createHash("sha256").update(body).digest();
    await this.store.put(key, this.crypto.encrypt(t.orgId, "attachment", body, key));
    let created: { created_at: Date; file_name: string | null };
    try {
      created = await this.db.run(t, async (c) => {
        const r = await c.query<{ created_at: Date; file_name: string | null }>(
          `insert into attachment (id, org_id, document_id, storage_key, file_name, content_type, size_bytes, sha256, uploaded_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning created_at, file_name`,
          [id, t.orgId, docId, key, cleanFileName(fileName), type, body.length, sha, t.userId],
        );
        await enqueue(c, t.orgId, "attachment.scan", { attachmentId: id }, `scan:${id}`);
        return r.rows[0] as { created_at: Date; file_name: string | null };
      });
    } catch (e) {
      await this.store.delete(key).catch(() => undefined);
      throw e;
    }
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "attachment.upload", resourceType: "attachment",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return { id, fileName: created.file_name, contentType: type, sizeBytes: body.length, scanStatus: "pending" as const, createdAt: created.created_at.toISOString() };
  }

  @Get("documents/:documentId/attachments")
  @RequirePermission("document.read")
  @ApiDoc({ tag: "documents", summary: "A document's attachments (metadata only)", responses: { 200: { description: "OK", schema: z.object({ items: z.array(attachmentSchema) }) }, 404: err("Not found") } })
  async attachments(@Req() req: AppRequest, @Param("documentId") documentId: string) {
    const t = requireTenant(req);
    const docId = pathId(documentId);
    const rows = await this.db.run(t, async (c) => {
      await this.loadDoc(c, t.orgId, docId);
      return (
        await c.query<{ id: string; file_name: string | null; content_type: string; size_bytes: number; scan_status: string; created_at: Date }>(
          `select a.id, a.file_name, a.content_type, a.size_bytes, a.scan_status, a.created_at from attachment a
              where a.org_id = $1 and a.document_id = $2
                and (a.renewal_submission_id is null
                     or exists (select 1 from renewal_submission rs where rs.id = a.renewal_submission_id and rs.org_id = a.org_id and rs.status = 'accepted'))
              order by a.created_at`,
          [t.orgId, docId],
        )
      ).rows;
    });
    return {
      items: rows.map((r) => ({ id: r.id, fileName: r.file_name, contentType: r.content_type, sizeBytes: r.size_bytes, scanStatus: r.scan_status, createdAt: r.created_at.toISOString() })),
    };
  }

  @Post("documents/:documentId/attachments/:attachmentId/download-link")
  @HttpCode(200)
  @RequirePermission("document.file.read")
  @ApiDoc({
    tag: "documents",
    summary: `A ${DOWNLOAD_LINK_SECONDS / 60}-minute download link bound to the requesting user (audited)`,
    description: "The link works only with the same user's bearer token, and membership and permission are re-checked when it is used.",
    responses: { 200: { description: "OK", schema: downloadLinkSchema }, 404: err("Not found"), 409: err("not_available: not scanned clean") },
  })
  async downloadLink(@Req() req: AppRequest, @Param("documentId") documentId: string, @Param("attachmentId") attachmentId: string) {
    const t = requireTenant(req);
    const docId = pathId(documentId);
    const attId = pathId(attachmentId);
    const status = await this.db.run(t, async (c) => {
      const r = await c.query<{ scan_status: string }>("select scan_status from attachment where org_id = $1 and document_id = $2 and id = $3", [t.orgId, docId, attId]);
      if (!r.rows[0]) throw new NotFoundException({ error: "not_found" });
      return r.rows[0].scan_status;
    });
    if (status !== "clean") throw new ConflictException({ error: "not_available", scanStatus: status });
    const exp = Math.floor(Date.now() / 1000) + DOWNLOAD_LINK_SECONDS;
    const payload = Buffer.from(JSON.stringify({ a: attId, o: t.orgId, u: t.userId, e: exp }), "utf8").toString("base64url");
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "attachment.link", resourceType: "attachment",
      resourceId: attId, outcome: "allowed", requestId: t.requestId,
    });
    return { url: `/files/${payload}.${this.crypto.sign(payload)}`, expiresAt: new Date(exp * 1000).toISOString() };
  }
}
