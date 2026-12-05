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
  PayloadTooLargeException,
  Post,
  Query,
  Req,
  ServiceUnavailableException,
  UnsupportedMediaTypeException,
  UseGuards,
} from "@nestjs/common";
import { ATTACHMENT_MAX_BYTES, type Permission } from "@saqrih/types";
import {
  errorResponseSchema,
  renewalListQuerySchema,
  renewalRejectSchema,
  renewalSubmissionListSchema,
  renewalSubmissionSchema,
  renewalSubmitSchema,
  selfServiceGrantSchema,
  selfServiceStatusSchema,
  selfViewSchema,
} from "@saqrih/validation";
import type { PoolClient } from "pg";
import { v7 as uuidv7 } from "uuid";
import { AuditService } from "../audit/audit.service";
import { PermissionGuard, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { ATTACHMENT_CONTENT_TYPES, expiryOf } from "../documents/documents.controller";
import { cleanFileName } from "../http/filename";
import { FieldCrypto } from "../platform/crypto";
import { BlobStore, sniffAttachmentType } from "../platform/providers";
import { type AppRequest, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";
import { enqueue, enqueueInvite, qatarToday } from "../worker/queue";

const err = (description: string) => ({ description, schema: errorResponseSchema });

interface SubmissionRow {
  id: string;
  document_id: string;
  document_type: string;
  employee_id: string;
  full_name: string;
  staff_no: string;
  current_expires_on: string | null;
  new_expires_on: string;
  note: string | null;
  status: "pending" | "accepted" | "rejected";
  reason: string | null;
  created_at: Date;
  reviewed_at: Date | null;
  submitted_by: string;
  file_id: string | null;
  file_status: "pending" | "clean" | "infected" | "error" | null;
  file_type: string | null;
  file_size: number | null;
}

const SUBMISSION_SELECT = `
  select rs.id, rs.document_id, t.name as document_type, rs.employee_id, e.full_name, e.staff_no,
         d.expires_on as current_expires_on, rs.new_expires_on, rs.note, rs.status, rs.reason, rs.created_at, rs.reviewed_at,
         rs.submitted_by, a.id as file_id, a.scan_status as file_status, a.content_type as file_type, a.size_bytes as file_size
    from renewal_submission rs
    join document d on d.id = rs.document_id and d.org_id = rs.org_id
    join document_type t on t.id = d.type_id
    join employee e on e.id = rs.employee_id and e.org_id = rs.org_id
    left join attachment a on a.renewal_submission_id = rs.id and a.org_id = rs.org_id`;

const toSubmission = (r: SubmissionRow) => ({
  id: r.id,
  documentId: r.document_id,
  documentType: r.document_type,
  employeeId: r.employee_id,
  employeeName: r.full_name,
  staffNo: r.staff_no,
  currentExpiresOn: r.current_expires_on,
  newExpiresOn: r.new_expires_on,
  note: r.note,
  status: r.status,
  reason: r.reason,
  createdAt: r.created_at.toISOString(),
  reviewedAt: r.reviewed_at?.toISOString() ?? null,
  file: r.file_id ? { attachmentId: r.file_id, scanStatus: r.file_status!, contentType: r.file_type!, sizeBytes: r.file_size! } : null,
});

/** Active members whose role has a permission, to notify them. */
export async function membersWith(c: PoolClient, orgId: string, permission: Permission): Promise<string[]> {
  const r = await c.query<{ id: string }>(
    `select distinct m.user_id as id from membership m join role_permission rp on rp.role_id = m.role_id and rp.permission = $2
      where m.org_id = $1 and m.status = 'active' and m.user_id is not null`,
    [orgId, permission],
  );
  return r.rows.map((x) => x.id);
}

/**
 * One notification per recipient. No ON CONFLICT: that would also apply the notification SELECT policy (own
 * rows only) to other people's rows; each event happens once (a report is created once, decided once).
 */
async function notify(c: PoolClient, orgId: string, userIds: string[], kind: "renewal.submitted" | "renewal.reviewed", s: SubmissionRow, extra: object = {}) {
  const data = { submissionId: s.id, documentType: s.document_type, employeeName: s.full_name, staffNo: s.staff_no, newExpiresOn: s.new_expires_on, ...extra };
  for (const u of userIds) {
    const id = uuidv7();
    await c.query(
      `insert into notification (id, org_id, user_id, kind, document_id, renewal_submission_id, data) values ($1, $2, $3, $4, $5, $6, $7)`,
      [id, orgId, u, kind, s.document_id, s.id, JSON.stringify(data)],
    );
    // M8.2: the worker makes the email (if the recipient wants it), so this session never writes to the outbox.
    await enqueue(c, orgId, "notification.email", { notificationId: id, userId: u }, `notify-email:${id}`);
  }
}

/**
 * A worker's own view (M8, ADR-018). Only the employee_self role has self.* permissions, and the database
 * (RESTRICTIVE policies, migration 0010) limits such a member to their own employee row and documents,
 * read-only, so these handlers cannot leak another person's data even if a query were wrong.
 */
@Controller("orgs/:orgId/self")
@UseGuards(TenantGuard, PermissionGuard)
export class SelfController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly crypto: FieldCrypto,
    private readonly store: BlobStore,
  ) {}

  @Post("renewals/:submissionId/file")
  @HttpCode(201)
  @RequirePermission("self.renewal.submit")
  @ApiDoc({
    tag: "self-service",
    summary: "Attach a photo or PDF of the renewed document to my pending report (raw body, max 10 MB, one file)",
    description: "Stored encrypted and quarantined until the malware scan is clean, like any attachment. HR sees it with the report.",
    binaryBody: { contentTypes: ATTACHMENT_CONTENT_TYPES, description: "The file" },
    responses: {
      201: { description: "Stored; scanStatus is pending", schema: renewalSubmissionSchema },
      404: err("Not found (not your report)"),
      409: err("not_pending or file_exists"),
      413: err("Larger than 10 MB"),
      415: err("unsupported_file_type"),
    },
  })
  async attach(@Req() req: AppRequest, @Param("submissionId") submissionId: string, @Body() body: unknown, @Headers("x-file-name") fileName?: string) {
    const t = requireTenant(req);
    const id = pathId(submissionId);
    if (this.store.name === "none") throw new ServiceUnavailableException({ error: "uploads_disabled" });
    if (!Buffer.isBuffer(body) || body.length === 0) throw new UnsupportedMediaTypeException({ error: "unsupported_file_type" });
    if (body.length > ATTACHMENT_MAX_BYTES) throw new PayloadTooLargeException({ error: "payload_too_large" });
    const type = sniffAttachmentType(body);
    if (!type) throw new UnsupportedMediaTypeException({ error: "unsupported_file_type" });
    // RLS shows a self-service member only their own reports: someone else's is simply not found.
    const sub = await this.db.run(t, async (c) =>
      (await c.query<SubmissionRow>(`${SUBMISSION_SELECT} where rs.org_id = $1 and rs.id = $2 and rs.submitted_by = $3`, [t.orgId, id, t.userId])).rows[0],
    );
    if (!sub) throw new NotFoundException({ error: "not_found" });
    if (sub.status !== "pending") throw new ConflictException({ error: "not_pending" });
    if (sub.file_id) throw new ConflictException({ error: "file_exists" });
    const attId = uuidv7();
    const key = `org/${t.orgId}/att/${attId}`;
    await this.store.put(key, this.crypto.encrypt(t.orgId, "attachment", body, key));
    let row: SubmissionRow;
    try {
      row = await this.db.run(t, async (c) => {
        await c.query(
          `insert into attachment (id, org_id, document_id, storage_key, file_name, content_type, size_bytes, sha256, uploaded_by, renewal_submission_id)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [attId, t.orgId, sub.document_id, key, cleanFileName(fileName), type, body.length, createHash("sha256").update(body).digest(), t.userId, id],
        );
        await enqueue(c, t.orgId, "attachment.scan", { attachmentId: attId }, `scan:${attId}`);
        return (await c.query<SubmissionRow>(`${SUBMISSION_SELECT} where rs.org_id = $1 and rs.id = $2`, [t.orgId, id])).rows[0]!;
      });
    } catch (e) {
      await this.store.delete(key).catch(() => undefined);
      if ((e as { code?: string }).code === "23505") throw new ConflictException({ error: "file_exists" });
      throw e;
    }
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "attachment.upload", resourceType: "attachment",
      resourceId: attId, outcome: "allowed", requestId: t.requestId,
    });
    return toSubmission(row);
  }

  @Get()
  @RequirePermission("self.read")
  @ApiDoc({
    tag: "self-service",
    summary: "My employee record, my documents (expiry only) and my renewal reports",
    responses: { 200: { description: "OK", schema: selfViewSchema }, 404: err("not_linked: no employee record is linked to you") },
  })
  async view(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const today = qatarToday();
    return this.db.run(t, async (c) => {
      const e = (
        await c.query<{ id: string; staff_no: string; full_name: string; job_title: string | null; status: string }>(
          "select id, staff_no, full_name, job_title, status from employee where org_id = $1 and user_id = $2",
          [t.orgId, t.userId],
        )
      ).rows[0];
      if (!e) throw new NotFoundException({ error: "not_linked" });
      const docs = (
        await c.query<{ id: string; code: string; name: string; expires_on: string | null; pending_id: string | null; pending_on: string | null; pending_at: Date | null }>(
          `select d.id, t.code, t.name, d.expires_on, rs.id as pending_id, rs.new_expires_on as pending_on, rs.created_at as pending_at
             from document d join document_type t on t.id = d.type_id
             left join renewal_submission rs on rs.document_id = d.id and rs.org_id = d.org_id and rs.status = 'pending'
            where d.org_id = $1 and d.employee_id = $2 and d.archived_at is null
            order by coalesce(d.expires_on, '9999-12-31'::date), t.code`,
          [t.orgId, e.id],
        )
      ).rows;
      const subs = (
        await c.query<SubmissionRow>(`${SUBMISSION_SELECT} where rs.org_id = $1 and rs.submitted_by = $2 order by rs.created_at desc limit 50`, [t.orgId, t.userId])
      ).rows;
      return {
        employee: { id: e.id, staffNo: e.staff_no, fullName: e.full_name, jobTitle: e.job_title, status: e.status },
        documents: docs.map((d) => ({
          id: d.id,
          typeCode: d.code,
          typeName: d.name,
          expiresOn: d.expires_on,
          expiry: expiryOf(d.expires_on, today),
          pendingSubmission: d.pending_id ? { id: d.pending_id, newExpiresOn: d.pending_on!, createdAt: d.pending_at!.toISOString() } : null,
        })),
        submissions: subs.map(toSubmission),
      };
    });
  }

  @Post("documents/:documentId/renewals")
  @HttpCode(201)
  @RequirePermission("self.renewal.submit")
  @ApiDoc({
    tag: "self-service",
    summary: "Report that one of my documents was renewed (HR accepts or rejects it)",
    body: renewalSubmitSchema,
    responses: {
      201: { description: "Reported", schema: renewalSubmissionSchema },
      400: err("Invalid body or not_later (the new expiry must be after the current one and after today)"),
      404: err("Not found (not your document)"),
      409: err("already_pending"),
    },
  })
  async submit(@Req() req: AppRequest, @Param("documentId") documentId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const docId = pathId(documentId);
    const input = parseInput(renewalSubmitSchema, body);
    const today = qatarToday();
    const id = uuidv7();
    const row = await this.db
      .run(t, async (c) => {
        // RLS returns only the caller's own documents, so another person's document is simply not found.
        const d = (
          await c.query<{ employee_id: string | null; expires_on: string | null; archived_at: Date | null }>(
            `select d.employee_id, d.expires_on, d.archived_at from document d join employee e on e.id = d.employee_id and e.org_id = d.org_id
              where d.org_id = $1 and d.id = $2 and e.user_id = $3`,
            [t.orgId, docId, t.userId],
          )
        ).rows[0];
        if (!d || d.archived_at || !d.employee_id) throw new NotFoundException({ error: "not_found" });
        const floor = d.expires_on && d.expires_on > today ? d.expires_on : today;
        if (input.newExpiresOn <= floor) throw new BadRequestException({ error: "not_later" });
        await c.query(
          `insert into renewal_submission (id, org_id, document_id, employee_id, submitted_by, new_expires_on, note)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [id, t.orgId, docId, d.employee_id, t.userId, input.newExpiresOn, input.note ?? null],
        );
        const s = (await c.query<SubmissionRow>(`${SUBMISSION_SELECT} where rs.org_id = $1 and rs.id = $2`, [t.orgId, id])).rows[0]!;
        await notify(c, t.orgId, await membersWith(c, t.orgId, "document.write"), "renewal.submitted", s);
        return s;
      })
      .catch((e: unknown) => {
        if ((e as { code?: string }).code === "23505") throw new ConflictException({ error: "already_pending" });
        throw e;
      });
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "renewal.submit", resourceType: "renewal_submission",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return toSubmission(row);
  }
}

/** HR's side: review renewal reports. Accepting one updates the document and re-plans its reminders. */
@Controller("orgs/:orgId/renewal-submissions")
@UseGuards(TenantGuard, PermissionGuard)
export class RenewalSubmissionsController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermission("document.write")
  @ApiDoc({ tag: "self-service", summary: "Renewal reports from employees (pending by default)", responses: { 200: { description: "OK", schema: renewalSubmissionListSchema } } })
  async list(@Req() req: AppRequest, @Query() query: unknown) {
    const t = requireTenant(req);
    const q = parseInput(renewalListQuerySchema, query);
    const rows = await this.db.run(t, async (c) =>
      (await c.query<SubmissionRow>(`${SUBMISSION_SELECT} where rs.org_id = $1 and rs.status = $2 order by rs.created_at desc limit 200`, [t.orgId, q.status])).rows,
    );
    return { items: rows.map(toSubmission) };
  }

  private async decide(req: AppRequest, submissionId: string, accept: boolean, reason: string | null) {
    const t = requireTenant(req);
    const id = pathId(submissionId);
    const today = qatarToday();
    const row = await this.db.run(t, async (c) => {
      const s = (await c.query<SubmissionRow>(`${SUBMISSION_SELECT} where rs.org_id = $1 and rs.id = $2 for update of rs`, [t.orgId, id])).rows[0];
      if (!s) throw new NotFoundException({ error: "not_found" });
      if (s.status !== "pending") throw new ConflictException({ error: "invalid_state" });
      if (accept && s.file_id && s.file_status !== "clean") {
        // Never accept on the strength of a file nobody can open yet, or one that failed the scan.
        throw new ConflictException({ error: s.file_status === "pending" ? "file_pending" : "file_not_clean" });
      }
      if (accept) {
        const doc = (await c.query<{ archived_at: Date | null }>("select archived_at from document where org_id = $1 and id = $2 for update", [t.orgId, s.document_id])).rows[0];
        if (!doc || doc.archived_at) throw new ConflictException({ error: "archived" });
        await c.query(
          "update document set expires_on = $3, version = version + 1, updated_at = now(), updated_by = $4 where org_id = $1 and id = $2",
          [t.orgId, s.document_id, s.new_expires_on, t.userId],
        );
        await c.query("select app_plan_reminders($1, $2)", [s.document_id, today]);
      }
      await c.query(
        "update renewal_submission set status = $3, reviewed_by = $4, reviewed_at = now(), reason = $5 where org_id = $1 and id = $2",
        [t.orgId, id, accept ? "accepted" : "rejected", t.userId, reason],
      );
      const after = (await c.query<SubmissionRow>(`${SUBMISSION_SELECT} where rs.org_id = $1 and rs.id = $2`, [t.orgId, id])).rows[0]!;
      await notify(c, t.orgId, [s.submitted_by], "renewal.reviewed", after, { status: after.status, reason });
      return after;
    });
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: accept ? "renewal.accept" : "renewal.reject", resourceType: "renewal_submission",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return toSubmission(row);
  }

  @Post(":submissionId/accept")
  @HttpCode(200)
  @RequirePermission("document.write")
  @ApiDoc({
    tag: "self-service",
    summary: "Accept a renewal report: the document's expiry becomes the reported date and reminders are re-planned",
    responses: { 200: { description: "Accepted", schema: renewalSubmissionSchema }, 404: err("Not found"), 409: err("invalid_state, archived, file_pending (the attached file is still being scanned) or file_not_clean") },
  })
  accept(@Req() req: AppRequest, @Param("submissionId") submissionId: string) {
    return this.decide(req, submissionId, true, null);
  }

  @Post(":submissionId/reject")
  @HttpCode(200)
  @RequirePermission("document.write")
  @ApiDoc({
    tag: "self-service",
    summary: "Reject a renewal report, with a reason the employee sees",
    body: renewalRejectSchema,
    responses: { 200: { description: "Rejected", schema: renewalSubmissionSchema }, 400: err("Invalid body"), 404: err("Not found"), 409: err("invalid_state") },
  })
  reject(@Req() req: AppRequest, @Param("submissionId") submissionId: string, @Body() body: unknown) {
    return this.decide(req, submissionId, false, parseInput(renewalRejectSchema, body).reason);
  }
}

/** HR gives an employee self-service access, by inviting their email. */
@Controller("orgs/:orgId/employees/:employeeId/self-service")
@UseGuards(TenantGuard, PermissionGuard)
export class SelfServiceAccessController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  private async status(c: PoolClient, orgId: string, employeeId: string) {
    const e = (
      await c.query<{ user_id: string | null; self_invite_email: string | null; email: string | null; left: boolean; suspended: boolean }>(
        `select e.user_id, e.self_invite_email, u.email, e.status = 'left' as left,
                exists (select 1 from membership m where m.org_id = e.org_id and m.user_id = e.user_id and m.status = 'suspended') as suspended
           from employee e left join app_user u on u.id = e.user_id where e.org_id = $1 and e.id = $2`,
        [orgId, employeeId],
      )
    ).rows[0];
    if (!e) throw new NotFoundException({ error: "not_found" });
    if (e.user_id) return { left: e.left, status: e.suspended ? ("suspended" as const) : ("active" as const), email: e.email };
    if (e.self_invite_email) return { left: e.left, status: "invited" as const, email: e.self_invite_email };
    return { left: e.left, status: "none" as const, email: null };
  }

  @Get()
  @RequirePermission("employee.read")
  @ApiDoc({ tag: "self-service", summary: "Whether this employee has self-service access", responses: { 200: { description: "OK", schema: selfServiceStatusSchema }, 404: err("Not found") } })
  async get(@Req() req: AppRequest, @Param("employeeId") employeeId: string) {
    const t = requireTenant(req);
    const id = pathId(employeeId);
    const { status, email } = await this.db.run(t, (c) => this.status(c, t.orgId, id));
    return { status, email };
  }

  @Post()
  @HttpCode(200)
  @RequirePermission("employee.write")
  @ApiDoc({
    tag: "self-service",
    summary: "Invite this employee to self-service by email (role employee_self). Repeating it emails the link again, at most once an hour",
    body: selfServiceGrantSchema,
    responses: {
      200: { description: "Invited or linked", schema: selfServiceStatusSchema },
      400: err("Invalid body"),
      404: err("Not found"),
      409: err("employee_left, already_active, already_member (that email has another role here) or email_in_use"),
    },
  })
  async grant(@Req() req: AppRequest, @Param("employeeId") employeeId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(employeeId);
    const { email } = parseInput(selfServiceGrantSchema, body);
    const result = await this.db
      .run(t, async (c) => {
        const cur = await this.status(c, t.orgId, id);
        if (cur.left) throw new ConflictException({ error: "employee_left" });
        if (cur.status === "active") throw new ConflictException({ error: "already_active" });
        const role = (await c.query<{ id: string }>("select id from role where key = 'employee_self' and org_id is null")).rows[0]!;
        // An existing member with that email: link only if they are already a self-service member here.
        const existing = (
          await c.query<{ user_id: string; role_key: string }>(
            "select m.user_id, r.key as role_key from membership m join app_user u on u.id = m.user_id join role r on r.id = m.role_id where m.org_id = $1 and u.email = $2",
            [t.orgId, email],
          )
        ).rows[0];
        if (existing && existing.role_key !== "employee_self") throw new ConflictException({ error: "already_member" });
        if (existing) {
          await c.query("update employee set user_id = $3, self_invite_email = null where org_id = $1 and id = $2", [t.orgId, id, existing.user_id]);
          await c.query("update membership set status = 'active' where org_id = $1 and user_id = $2 and status = 'suspended'", [t.orgId, existing.user_id]);
        } else if (cur.status === "suspended") {
          throw new ConflictException({ error: "email_in_use" }); // restoring access keeps the person's own address
        } else {
          // A corrected address replaces the old invitation, so the wrong person can no longer accept it.
          if (cur.email && cur.email !== email) {
            await c.query("delete from membership where org_id = $1 and invited_email = $2 and role_id = $3 and user_id is null and status = 'invited'", [t.orgId, cur.email, role.id]);
          }
          const invited = (await c.query<{ id: string }>("select id from membership where org_id = $1 and invited_email = $2", [t.orgId, email])).rows[0];
          const inviteId = invited?.id ?? uuidv7();
          if (!invited) {
            await c.query("insert into membership (id, org_id, invited_email, role_id, status) values ($1, $2, $3, $4, 'invited')", [inviteId, t.orgId, email, role.id]);
          }
          await enqueueInvite(c, t.orgId, inviteId);
          await c.query("update employee set self_invite_email = $3 where org_id = $1 and id = $2", [t.orgId, id, email]);
        }
        const { status, email: now } = await this.status(c, t.orgId, id);
        return { status, email: now };
      })
      .catch((e: unknown) => {
        if ((e as { code?: string }).code === "23505") throw new ConflictException({ error: "email_in_use" });
        throw e;
      });
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "employee.self_service_grant", resourceType: "employee",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return result;
  }
}
