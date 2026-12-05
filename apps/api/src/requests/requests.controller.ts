import { createHash } from "node:crypto";
import {
  Body, ConflictException, Controller, ForbiddenException, Get, Headers, HttpCode, NotFoundException, Param, PayloadTooLargeException, Post, Query, Req, StreamableFile, ServiceUnavailableException,
  UnsupportedMediaTypeException, UseGuards,
} from "@nestjs/common";
import { ATTACHMENT_MAX_BYTES } from "@saqrih/types";
import {
  errorResponseSchema,
  staffRequestCommentSchema,
  staffRequestCreateSchema,
  staffRequestListQuerySchema,
  staffRequestListSchema,
  staffRequestSchema,
  staffRequestStatusSchema,
  uuidSchema,
} from "@saqrih/validation";
import type { PoolClient } from "pg";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { AuditService } from "../audit/audit.service";
import { PermissionGuard, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { ATTACHMENT_CONTENT_TYPES } from "../documents/documents.controller";
import { cleanFileName } from "../http/filename";
import { type AppRequest, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";
import { FieldCrypto } from "../platform/crypto";
import { BlobStore, sniffAttachmentType } from "../platform/providers";
import { membersWith } from "../self/self-service.controller";
import { enqueue, qatarToday } from "../worker/queue";
import { type LetterFacts, letterLines, letterPdf } from "./letter";

const err = (description: string) => ({ description, schema: errorResponseSchema });
const okSchema = z.object({ ok: z.boolean() });
const idSchema = z.object({ id: uuidSchema });
const MAX_FILES = 10;
const LETTERS = ["salary_certificate", "employment_certificate", "experience_letter"] as const;
const EXT: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };

interface Row {
  id: string; employee_id: string; full_name: string; staff_no: string; user_id: string | null; type: string; urgent: boolean; status: string;
  assigned_to: string | null; assignee: string | null; due_on: string | null; created_at: Date; updated_at: Date;
}
interface Tenant { orgId: string; userId: string }

const SELECT = `select r.id, r.employee_id, e.full_name, e.staff_no, e.user_id, r.type, r.urgent, r.status, r.assigned_to, u.display_name as assignee, r.due_on, r.created_at, r.updated_at
  from staff_request r join employee e on e.id = r.employee_id left join app_user u on u.id = r.assigned_to`;
const toRequest = (r: Row) => ({
  id: r.id, employeeId: r.employee_id, employeeName: r.full_name, staffNo: r.staff_no, type: r.type, urgent: r.urgent, status: r.status,
  assignee: r.assignee, dueOn: r.due_on, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
});
const isOpen = (r: Row) => r.status === "open" || r.status === "in_progress";

/**
 * The same request seen from two sides. HR routes need request.manage; /self routes need the worker's own permissions
 * and always add "and it is mine" (`own`), on top of the database's own limit for self-service members.
 */
@Controller("orgs/:orgId")
@UseGuards(TenantGuard, PermissionGuard)
export class StaffRequestsController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly store: BlobStore,
  ) {}

  private record(req: AppRequest, action: string, resourceId: string) {
    const t = requireTenant(req);
    return this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action, resourceType: "staff_request", resourceId, outcome: "allowed", requestId: t.requestId });
  }

  private async find(c: PoolClient, t: Tenant, id: string, own: boolean, open = false): Promise<Row> {
    const r = (await c.query<Row>(`${SELECT} where r.org_id = $1 and r.id = $2 and (not $3 or e.user_id = $4)`, [t.orgId, id, own, t.userId])).rows[0];
    if (!r) throw new NotFoundException({ error: "not_found" });
    if (open && !isOpen(r)) throw new ConflictException({ error: "request_closed" });
    return r;
  }

  private event(c: PoolClient, t: Tenant, id: string, status: string | null, body: string | null) {
    return c.query("insert into staff_request_event (id, org_id, request_id, actor_id, status, body) values ($1, $2, $3, $4, $5, $6)", [uuidv7(), t.orgId, id, t.userId, status, body || null]);
  }

  /** Tells the other side: the worker, or whoever handles the request (all of HR until someone does). Never the text. */
  private async notify(c: PoolClient, t: Tenant, r: Row, own: boolean) {
    const to = !own ? [r.user_id] : r.assigned_to ? [r.assigned_to] : await membersWith(c, t.orgId, "request.manage");
    const data = { requestId: r.id, type: r.type, status: r.status, employeeName: r.full_name, staffNo: r.staff_no, toWorker: !own };
    for (const u of to) if (u) await c.query("insert into notification (id, org_id, user_id, kind, data) values ($1, $2, $3, 'request.update', $4)", [uuidv7(), t.orgId, u, JSON.stringify(data)]);
  }

  private async view(req: AppRequest, requestId: string, own: boolean) {
    const t = requireTenant(req);
    const id = pathId(requestId);
    const v = await this.db.run(t, async (c) => {
      const r = await this.find(c, t, id, own);
      const events = await c.query<{ actor_id: string; status: string | null; body: string | null; created_at: Date }>(
        "select actor_id, status, body, created_at from staff_request_event where org_id = $1 and request_id = $2 order by created_at, id", [t.orgId, id]);
      const files = await c.query<{ id: string; file_name: string | null; scan_status: string; uploaded_by: string; created_at: Date }>(
        "select id, file_name, scan_status, uploaded_by, created_at from attachment where org_id = $1 and staff_request_id = $2 order by created_at, id", [t.orgId, id]);
      return {
        ...toRequest(r),
        events: events.rows.map((e) => ({ fromWorker: e.actor_id === r.user_id, status: e.status, text: e.body, createdAt: e.created_at.toISOString() })),
        files: files.rows.map((f) => ({ id: f.id, fileName: f.file_name, scanStatus: f.scan_status, fromWorker: f.uploaded_by === r.user_id, createdAt: f.created_at.toISOString() })),
      };
    });
    await this.record(req, "request.read", id);
    return v;
  }

  private async comment(req: AppRequest, requestId: string, body: unknown, own: boolean) {
    const t = requireTenant(req);
    const id = pathId(requestId);
    const { text } = parseInput(staffRequestCommentSchema, body);
    await this.db.run(t, async (c) => {
      const r = await this.find(c, t, id, own, true);
      await this.event(c, t, id, null, text);
      await this.notify(c, t, r, own);
    });
    await this.record(req, "request.comment", id);
    return { ok: true };
  }

  private async upload(req: AppRequest, requestId: string, body: unknown, fileName: string | undefined, own: boolean) {
    const t = requireTenant(req);
    const id = pathId(requestId);
    if (this.store.name === "none") throw new ServiceUnavailableException({ error: "uploads_disabled" });
    if (!Buffer.isBuffer(body) || body.length === 0) throw new UnsupportedMediaTypeException({ error: "unsupported_file_type" });
    if (body.length > ATTACHMENT_MAX_BYTES) throw new PayloadTooLargeException({ error: "payload_too_large" });
    const type = sniffAttachmentType(body);
    if (!type) throw new UnsupportedMediaTypeException({ error: "unsupported_file_type" });
    const check = async (c: PoolClient) => {
      const r = await this.find(c, t, id, own, true);
      const n = await c.query("select 1 from attachment where org_id = $1 and staff_request_id = $2", [t.orgId, id]);
      if ((n.rowCount ?? 0) >= MAX_FILES) throw new ConflictException({ error: "too_many_files" });
      return r;
    };
    await this.db.run(t, check); // before anything is stored
    const fileId = uuidv7();
    const key = `org/${t.orgId}/att/${fileId}`;
    await this.store.put(key, this.crypto.encrypt(t.orgId, "attachment", body, key));
    try {
      await this.db.run(t, async (c) => {
        const r = await check(c);
        await c.query(
          "insert into attachment (id, org_id, staff_request_id, storage_key, file_name, content_type, size_bytes, sha256, uploaded_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
          [fileId, t.orgId, id, key, cleanFileName(fileName), type, body.length, createHash("sha256").update(body).digest(), t.userId],
        );
        await enqueue(c, t.orgId, "attachment.scan", { attachmentId: fileId }, `scan:${fileId}`);
        await this.notify(c, t, r, own);
      });
    } catch (e) {
      await this.store.delete(key).catch(() => undefined);
      throw e;
    }
    await this.record(req, "request.file_upload", id);
    return { id: fileId };
  }

  private async download(req: AppRequest, requestId: string, fileId: string, own: boolean) {
    const t = requireTenant(req);
    const [id, file] = [pathId(requestId), pathId(fileId)];
    const a = await this.db.run(t, async (c) => {
      await this.find(c, t, id, own);
      return (
        await c.query<{ storage_key: string; content_type: string; sha256: Buffer; scan_status: string }>(
          "select storage_key, content_type, sha256, scan_status from attachment where org_id = $1 and staff_request_id = $2 and id = $3", [t.orgId, id, file])
      ).rows[0];
    });
    if (!a) throw new NotFoundException({ error: "not_found" });
    if (a.scan_status !== "clean") throw new ConflictException({ error: "not_available" });
    const data = this.crypto.decrypt(t.orgId, "attachment", await this.store.get(a.storage_key), a.storage_key);
    if (!createHash("sha256").update(data).digest().equals(a.sha256)) throw new Error("attachment integrity check failed");
    await this.record(req, "request.file_download", id);
    return new StreamableFile(data, { type: a.content_type, disposition: `attachment; filename="request.${EXT[a.content_type] ?? "bin"}"` });
  }

  /** The letter a request asks for, written from the employee's record as it is now. */
  private async letter(req: AppRequest, requestId: string) {
    const t = requireTenant(req);
    const id = pathId(requestId);
    const { type, facts, document } = await this.db.run(t, async (c) => {
      const r = await this.find(c, t, id, false, true);
      const type = LETTERS.find((l) => l === r.type);
      if (!type) throw new NotFoundException({ error: "not_found" });
      const salary = type === "salary_certificate";
      if (salary && !t.permissions.has("payroll.read")) throw new ForbiddenException({ error: "forbidden" });
      const facts = (
        await c.query<Omit<LetterFacts, "type" | "today" | "qid" | "pay">>(
          `select o.legal_name as company, o.cr_no as "crNo", e.full_name as name, e.staff_no as "staffNo", e.job_title as "jobTitle", e.joined_on as "joinedOn",
                  e.status = 'left' as left, e.left_on as "leftOn"
             from employee e join organisation o on o.id = e.org_id where e.org_id = $1 and e.id = $2`, [t.orgId, r.employee_id])
      ).rows[0];
      if (!facts) throw new NotFoundException({ error: "not_found" });
      const pay = salary ? (await c.query<NonNullable<LetterFacts["pay"]>>("select basic, housing, food, transport from employee_pay where org_id = $1 and employee_id = $2", [t.orgId, r.employee_id])).rows[0] : null;
      const document = t.permissions.has("document.number.read")
        ? (await c.query<{ id: string; number_enc: Buffer }>(
            `select d.id, d.number_enc from document d join document_type y on y.id = d.type_id
              where d.org_id = $1 and d.employee_id = $2 and y.code = 'QID' and y.org_id is null and d.archived_at is null and d.number_enc is not null
              order by d.expires_on desc nulls last, d.id limit 1`, [t.orgId, r.employee_id])).rows[0]
        : undefined;
      return { type, document, facts: { ...facts, pay: pay ?? null } };
    });
    const qid = document ? this.crypto.decrypt(t.orgId, "doc-number", document.number_enc, document.id).toString("utf8") : null;
    const lines = letterLines({ ...facts, type, qid, today: qatarToday() });
    if (!lines) throw new ConflictException({ error: "letter_incomplete" });
    const pdf = letterPdf(lines);
    if (!pdf) throw new ConflictException({ error: "letter_characters" });
    if (document) await this.audit.record({ actorUserId: t.userId, orgId: t.orgId, action: "document.number_reveal", resourceType: "document", resourceId: document.id, outcome: "allowed", requestId: t.requestId });
    await this.record(req, "request.letter", id);
    return { pdf, fileName: `${type.replace("_", "-")}.pdf` };
  }

  // --- HR -----------------------------------------------------------------------------------------

  @Get("staff-requests")
  @RequirePermission("request.manage")
  @ApiDoc({ tag: "staff-requests", summary: "Open requests (urgent, then oldest first) or the latest closed ones", query: staffRequestListQuerySchema, responses: { 200: { description: "OK", schema: staffRequestListSchema }, 400: err("Invalid query") } })
  async list(@Req() req: AppRequest, @Query() query: unknown) {
    const t = requireTenant(req);
    const { state } = parseInput(staffRequestListQuerySchema, query, "invalid_query");
    const where = state === "open" ? "r.status in ('open', 'in_progress') order by r.urgent desc, r.created_at" : "r.status not in ('open', 'in_progress') order by r.updated_at desc";
    const rows = await this.db.run(t, async (c) => (await c.query<Row>(`${SELECT} where r.org_id = $1 and ${where} limit 200`, [t.orgId])).rows);
    return { items: rows.map(toRequest) };
  }

  @Get("staff-requests/:requestId")
  @RequirePermission("request.manage")
  @ApiDoc({ tag: "staff-requests", summary: "One request with its timeline and files (audited)", responses: { 200: { description: "OK", schema: staffRequestSchema }, 404: err("Not found") } })
  get(@Req() req: AppRequest, @Param("requestId") id: string) {
    return this.view(req, id, false);
  }

  @Post("staff-requests/:requestId/comments")
  @HttpCode(200)
  @RequirePermission("request.manage")
  @ApiDoc({ tag: "staff-requests", summary: "Reply to the worker", body: staffRequestCommentSchema, responses: { 200: { description: "Sent", schema: okSchema }, 404: err("Not found"), 409: err("request_closed") } })
  reply(@Req() req: AppRequest, @Param("requestId") id: string, @Body() body: unknown) {
    return this.comment(req, id, body, false);
  }

  @Post("staff-requests/:requestId/status")
  @HttpCode(200)
  @RequirePermission("request.manage")
  @ApiDoc({
    tag: "staff-requests",
    summary: "Take, finish or decline a request (the worker is notified)",
    description: "in_progress assigns it to you and may set the expected date.",
    body: staffRequestStatusSchema,
    responses: { 200: { description: "Saved", schema: okSchema }, 400: err("Invalid body"), 404: err("Not found"), 409: err("request_closed") },
  })
  async setStatus(@Req() req: AppRequest, @Param("requestId") requestId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(requestId);
    const b = parseInput(staffRequestStatusSchema, body);
    await this.db.run(t, async (c) => {
      const r = await this.find(c, t, id, false, true);
      const done = await c.query(
        `update staff_request set status = $3, due_on = coalesce($4, due_on), assigned_to = case when $3 = 'in_progress' then $5 else coalesce(assigned_to, $5) end, updated_at = now()
          where org_id = $1 and id = $2 and status in ('open', 'in_progress')`,
        [t.orgId, id, b.status, b.dueOn ?? null, t.userId],
      );
      if (!done.rowCount) throw new ConflictException({ error: "request_closed" });
      await this.event(c, t, id, b.status, b.text ?? null);
      await this.notify(c, t, { ...r, status: b.status }, false);
    });
    await this.record(req, "request.status", id);
    return { ok: true };
  }

  @Post("staff-requests/:requestId/files")
  @HttpCode(201)
  @RequirePermission("request.manage")
  @ApiDoc({
    tag: "staff-requests",
    summary: "Attach a file for the worker, such as the finished letter (raw body, max 10 MB, 10 files)",
    binaryBody: { contentTypes: ATTACHMENT_CONTENT_TYPES, description: "PDF, JPEG or PNG" },
    responses: { 201: { description: "Stored; available once the virus scan is clean", schema: idSchema }, 404: err("Not found"), 409: err("request_closed or too_many_files"), 413: err("Larger than 10 MB"), 415: err("unsupported_file_type") },
  })
  addFile(@Req() req: AppRequest, @Param("requestId") id: string, @Body() body: unknown, @Headers("x-file-name") name?: string) {
    return this.upload(req, id, body, name, false);
  }

  @Get("staff-requests/:requestId/letter")
  @RequirePermission("request.manage")
  @ApiDoc({
    tag: "staff-requests",
    summary: "The certificate or letter asked for, written from the employee's record (PDF; audited)",
    description: "Nothing is stored or sent. A salary certificate also needs payroll.read.",
    responses: { 200: { description: "The letter", contentType: "application/pdf" }, 404: err("Not found, or not a request for a letter"), 409: err("request_closed, letter_incomplete (the record lacks something) or letter_characters") },
  })
  async previewLetter(@Req() req: AppRequest, @Param("requestId") id: string) {
    const { pdf, fileName } = await this.letter(req, id);
    return new StreamableFile(pdf, { type: "application/pdf", disposition: `attachment; filename="${fileName}"` });
  }

  @Post("staff-requests/:requestId/letter")
  @HttpCode(201)
  @RequirePermission("request.manage")
  @ApiDoc({
    tag: "staff-requests",
    summary: "Attach that letter to the request, for the worker",
    responses: { 201: { description: "Stored; available once the virus scan is clean", schema: idSchema }, 404: err("Not found, or not a request for a letter"), 409: err("request_closed, letter_incomplete, letter_characters or too_many_files") },
  })
  async attachLetter(@Req() req: AppRequest, @Param("requestId") id: string) {
    const { pdf, fileName } = await this.letter(req, id);
    return this.upload(req, id, pdf, fileName, false);
  }

  @Get("staff-requests/:requestId/files/:fileId")
  @RequirePermission("request.manage")
  @ApiDoc({ tag: "staff-requests", summary: "Download a file (audited)", responses: { 200: { description: "The file", contentType: "application/octet-stream" }, 404: err("Not found"), 409: err("not_available: not scanned clean") } })
  getFile(@Req() req: AppRequest, @Param("requestId") id: string, @Param("fileId") fileId: string) {
    return this.download(req, id, fileId, false);
  }

  // --- The worker ---------------------------------------------------------------------------------

  @Get("self/requests")
  @RequirePermission("self.read")
  @ApiDoc({ tag: "self-service", summary: "My requests, newest first", responses: { 200: { description: "OK", schema: staffRequestListSchema } } })
  async mine(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) => (await c.query<Row>(`${SELECT} where r.org_id = $1 and e.user_id = $2 order by r.created_at desc limit 200`, [t.orgId, t.userId])).rows);
    return { items: rows.map(toRequest) };
  }

  @Post("self/requests")
  @HttpCode(201)
  @RequirePermission("self.request")
  @ApiDoc({ tag: "self-service", summary: "Ask HR for a letter, certificate or help", body: staffRequestCreateSchema, responses: { 201: { description: "Sent", schema: idSchema }, 400: err("Invalid body"), 404: err("not_linked") } })
  async create(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const b = parseInput(staffRequestCreateSchema, body);
    const id = uuidv7();
    await this.db.run(t, async (c) => {
      const e = (await c.query<{ id: string }>("select id from employee where org_id = $1 and user_id = $2", [t.orgId, t.userId])).rows[0];
      if (!e) throw new NotFoundException({ error: "not_linked" });
      await c.query("insert into staff_request (id, org_id, employee_id, type, urgent) values ($1, $2, $3, $4, $5)", [id, t.orgId, e.id, b.type, b.urgent]);
      await this.event(c, t, id, "open", b.text);
      await this.notify(c, t, await this.find(c, t, id, true), true);
    });
    await this.record(req, "request.create", id);
    return { id };
  }

  @Get("self/requests/:requestId")
  @RequirePermission("self.read")
  @ApiDoc({ tag: "self-service", summary: "One of my requests, with its timeline and files", responses: { 200: { description: "OK", schema: staffRequestSchema }, 404: err("Not found") } })
  getMine(@Req() req: AppRequest, @Param("requestId") id: string) {
    return this.view(req, id, true);
  }

  @Post("self/requests/:requestId/comments")
  @HttpCode(200)
  @RequirePermission("self.request")
  @ApiDoc({ tag: "self-service", summary: "Add a comment to my request", body: staffRequestCommentSchema, responses: { 200: { description: "Sent", schema: okSchema }, 404: err("Not found"), 409: err("request_closed") } })
  replyMine(@Req() req: AppRequest, @Param("requestId") id: string, @Body() body: unknown) {
    return this.comment(req, id, body, true);
  }

  @Post("self/requests/:requestId/withdraw")
  @HttpCode(200)
  @RequirePermission("self.request")
  @ApiDoc({ tag: "self-service", summary: "Withdraw my request", responses: { 200: { description: "Withdrawn", schema: okSchema }, 404: err("Not found"), 409: err("request_closed") } })
  async withdraw(@Req() req: AppRequest, @Param("requestId") requestId: string) {
    const t = requireTenant(req);
    const id = pathId(requestId);
    await this.db.run(t, async (c) => {
      const found = await this.find(c, t, id, true, true);
      const r = await c.query("update staff_request set status = 'withdrawn', updated_at = now() where org_id = $1 and id = $2 and status in ('open', 'in_progress')", [t.orgId, id]);
      if (!r.rowCount) throw new ConflictException({ error: "request_closed" });
      await this.event(c, t, id, "withdrawn", null);
      await this.notify(c, t, { ...found, status: "withdrawn" }, true);
    });
    await this.record(req, "request.withdraw", id);
    return { ok: true };
  }

  @Post("self/requests/:requestId/files")
  @HttpCode(201)
  @RequirePermission("self.request")
  @ApiDoc({
    tag: "self-service",
    summary: "Attach a photo or PDF to my request (raw body, max 10 MB, 10 files)",
    binaryBody: { contentTypes: ATTACHMENT_CONTENT_TYPES, description: "PDF, JPEG or PNG" },
    responses: { 201: { description: "Stored; available once the virus scan is clean", schema: idSchema }, 404: err("Not found"), 409: err("request_closed or too_many_files"), 413: err("Larger than 10 MB"), 415: err("unsupported_file_type") },
  })
  addMyFile(@Req() req: AppRequest, @Param("requestId") id: string, @Body() body: unknown, @Headers("x-file-name") name?: string) {
    return this.upload(req, id, body, name, true);
  }

  @Get("self/requests/:requestId/files/:fileId")
  @RequirePermission("self.read")
  @ApiDoc({ tag: "self-service", summary: "Download a file from my request (audited)", responses: { 200: { description: "The file", contentType: "application/octet-stream" }, 404: err("Not found"), 409: err("not_available: not scanned clean") } })
  getMyFile(@Req() req: AppRequest, @Param("requestId") id: string, @Param("fileId") fileId: string) {
    return this.download(req, id, fileId, true);
  }
}
