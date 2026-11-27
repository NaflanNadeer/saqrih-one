import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, NotFoundException, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { CASE_STATUSES, CASE_TRANSITIONS, type CaseStatus } from "@saqrih/types";
import {
  caseBoardSchema,
  caseCommentSchema,
  caseCreateSchema,
  caseDetailSchema,
  caseListQuerySchema,
  casePageSchema,
  casePatchSchema,
  caseSchema,
  caseStatusSchema,
  checklistToggleSchema,
  errorResponseSchema,
  quoteCreateSchema,
  quoteDecisionSchema,
  quoteSchema,
} from "@saqrih/validation";
import type { PoolClient } from "pg";
import { v7 as uuidv7 } from "uuid";
import { AuditService } from "../audit/audit.service";
import { PermissionGuard, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";
import { enqueue, qatarToday } from "../worker/queue";

const err = (description: string) => ({ description, schema: errorResponseSchema });

interface CaseRow {
  id: string;
  ref_no: string;
  title: string;
  service_type: string;
  status: CaseStatus;
  org_id: string;
  agency_org_id: string | null;
  document_id: string | null;
  employee_id: string | null;
  assignee_user_id: string | null;
  due_on: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
  closed_at: Date | null;
}

const CASE_COLS = `id, ref_no, title, service_type, status, org_id, agency_org_id, document_id, employee_id, assignee_user_id,
  due_on, version, created_at, updated_at, closed_at`;

const toCase = (r: CaseRow) => ({
  id: r.id,
  refNo: r.ref_no,
  title: r.title,
  serviceType: r.service_type,
  status: r.status,
  clientOrgId: r.org_id,
  agencyOrgId: r.agency_org_id,
  documentId: r.document_id,
  employeeId: r.employee_id,
  assigneeUserId: r.assignee_user_id,
  dueOn: r.due_on,
  version: r.version,
  createdAt: r.created_at.toISOString(),
  updatedAt: r.updated_at.toISOString(),
  closedAt: r.closed_at?.toISOString() ?? null,
});

interface QuoteRow {
  id: string;
  agency_fee: string;
  government_fee: string;
  currency: "QAR";
  note: string | null;
  status: "sent" | "approved" | "rejected" | "withdrawn";
  sent_at: Date;
  decided_at: Date | null;
}
const toQuote = (q: QuoteRow) => ({
  id: q.id,
  agencyFee: Number(q.agency_fee),
  governmentFee: Number(q.government_fee),
  total: Math.round((Number(q.agency_fee) + Number(q.government_fee)) * 100) / 100,
  currency: q.currency,
  note: q.note,
  status: q.status,
  sentAt: q.sent_at.toISOString(),
  decidedAt: q.decided_at?.toISOString() ?? null,
});

const handlerOf = (c: CaseRow) => c.agency_org_id ?? c.org_id;

/** Shared events on agency cases that notify the other party. */
const NOTIFY_KINDS = new Set(["created", "status", "comment", "quote_sent", "quote_approved", "quote_rejected"]);

/**
 * Renewal cases. The same routes serve both sides; the session's org decides the view (migration 0006):
 *  - a company sees every case about itself, in-house or handled by an agency;
 *  - an agency sees the cases it handles, only for clients whose delegation (renewals) is active.
 * Only the handler changes a case. The client company comments and approves or rejects quotes.
 * Statuses are internal workflow states and are never presented as government statuses.
 */
@Controller("orgs/:orgId/cases")
@UseGuards(TenantGuard, PermissionGuard)
export class CasesController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  private async load(c: PoolClient, id: string, lock = false): Promise<CaseRow> {
    const r = await c.query<CaseRow>(`select ${CASE_COLS} from service_case where id = $1${lock ? " for update" : ""}`, [id]);
    const row = r.rows[0];
    if (!row) throw new NotFoundException({ error: "not_found" });
    return row;
  }

  /**
   * Appends a timeline event. A shared event of interest on an agency case also queues a notification
   * for the OTHER party (client <-> agency); the worker delivers it as that organisation, under RLS.
   */
  private async event(c: PoolClient, cs: CaseRow, actor: { userId: string; orgId: string }, kind: string, visibility: "internal" | "shared", payload: object = {}) {
    const r = await c.query<{ id: string }>(
      "insert into case_event (org_id, case_id, actor_user_id, actor_org_id, kind, visibility, payload) values ($1, $2, $3, $4, $5, $6, $7) returning id",
      [cs.org_id, cs.id, actor.userId, actor.orgId, kind, visibility, JSON.stringify(payload)],
    );
    const eventId = r.rows[0]!.id;
    if (cs.agency_org_id && visibility === "shared" && NOTIFY_KINDS.has(kind)) {
      const target = actor.orgId === cs.org_id ? cs.agency_org_id : cs.org_id;
      await enqueue(c, actor.orgId, "case.notify", { caseId: cs.id, eventId, targetOrgId: target }, `case-event:${eventId}`);
    }
  }

  /** Audit in the handler's log and, for agency cases, in the client's log too (customer-visible). */
  private async record(t: { userId: string; orgId: string; requestId: string }, cs: { id: string; org_id: string; agency_org_id: string | null }, action: string) {
    const orgs = new Set([t.orgId, cs.org_id]);
    for (const orgId of orgs) {
      await this.audit.record({ actorUserId: t.userId, orgId, action, resourceType: "case", resourceId: cs.id, outcome: "allowed", requestId: t.requestId });
    }
  }

  // -------------------------------------------------------------------------
  @Get()
  @RequirePermission("case.read")
  @ApiDoc({ tag: "cases", summary: "Cases, newest first (table view)", query: caseListQuerySchema, responses: { 200: { description: "OK", schema: casePageSchema } } })
  async list(@Req() req: AppRequest, @Query() query: unknown) {
    const t = requireTenant(req);
    const q = parseInput(caseListQuerySchema, query, "invalid_query");
    const where = ["true"];
    const params: unknown[] = [];
    const p = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    if (q.status) where.push(`status = ${p(q.status)}`);
    if (q.clientOrgId) where.push(`org_id = ${p(q.clientOrgId)}`);
    if (q.assignee) where.push(`assignee_user_id = ${p(q.assignee === "me" ? t.userId : q.assignee)}`);
    if (q.open === "true") where.push("closed_at is null");
    if (q.open === "false") where.push("closed_at is not null");
    // Keyset on the id alone: case ids are UUIDv7 (time-ordered, unique). A timestamp cursor would be
    // truncated to milliseconds by JavaScript and could skip cases created within the same millisecond.
    if (q.after) {
      const id = Buffer.from(q.after, "base64url").toString("utf8");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw new BadRequestException({ error: "invalid_query", fields: ["after"] });
      where.push(`id < ${p(id)}::uuid`);
    }
    const rows = await this.db.run(t, async (c) =>
      (await c.query<CaseRow>(`select ${CASE_COLS} from service_case where ${where.join(" and ")} order by id desc limit ${p(q.limit + 1)}`, params)).rows,
    );
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toCase),
      next: rows.length > q.limit && last ? Buffer.from(last.id, "utf8").toString("base64url") : null,
    };
  }

  @Get("board")
  @RequirePermission("case.read")
  @ApiDoc({
    tag: "cases",
    summary: "Kanban board: one column per status with its count and up to 50 cases, soonest due first",
    description: "Closed columns (completed, cancelled) show cases closed in the last 30 days.",
    responses: { 200: { description: "OK", schema: caseBoardSchema } },
  })
  async board(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) =>
      (
        await c.query<CaseRow & { rn: number; total: number }>(
          `select * from (
             select ${CASE_COLS},
                    row_number() over (partition by status order by due_on nulls last, created_at) as rn,
                    count(*) over (partition by status)::int as total
               from service_case
              where closed_at is null or closed_at > now() - interval '30 days') x
            where rn <= 50`,
        )
      ).rows,
    );
    return {
      columns: CASE_STATUSES.map((status) => {
        const items = rows.filter((r) => r.status === status);
        return { status, count: items[0]?.total ?? 0, items: items.map(toCase) };
      }),
    };
  }

  @Get(":caseId")
  @RequirePermission("case.read")
  @ApiDoc({
    tag: "cases",
    summary: "One case with checklist, timeline and quotes",
    description: "The timeline shows shared events and your own organisation's internal notes; the other side's internal notes are never returned.",
    responses: { 200: { description: "OK", schema: caseDetailSchema }, 404: err("Not found") },
  })
  async get(@Req() req: AppRequest, @Param("caseId") caseId: string) {
    const t = requireTenant(req);
    const id = pathId(caseId);
    return this.db.run(t, async (c) => {
      const cs = await this.load(c, id);
      const checklist = (
        await c.query<{ id: string; label: string; position: number; done_at: Date | null }>(
          "select id, label, position, done_at from case_checklist_item where case_id = $1 order by position",
          [id],
        )
      ).rows;
      const events = (
        await c.query<{ id: string; kind: string; visibility: "internal" | "shared"; actor_org_id: string; actor_user_id: string | null; payload: Record<string, unknown>; created_at: Date }>(
          "select id, kind, visibility, actor_org_id, actor_user_id, payload, created_at from case_event where case_id = $1 order by created_at, id",
          [id],
        )
      ).rows;
      const quotes = (
        await c.query<QuoteRow>("select id, agency_fee, government_fee, currency, note, status, sent_at, decided_at from case_quote where case_id = $1 order by sent_at", [id])
      ).rows;
      // For agency cases: whether the agency still holds an active renewals delegation. When it does not,
      // the client may cancel the case (migration 0007), so clients need to know.
      const agencyAccessActive = cs.agency_org_id
        ? ((await c.query<{ ok: boolean }>("select app_delegation_active($1, $2, 'renewals') as ok", [cs.agency_org_id, cs.org_id])).rows[0]?.ok ?? false)
        : null;
      return {
        ...toCase(cs),
        agencyAccessActive,
        checklist: checklist.map((i) => ({ id: i.id, label: i.label, position: i.position, done: i.done_at !== null, doneAt: i.done_at?.toISOString() ?? null })),
        events: events.map((e) => ({
          id: e.id, kind: e.kind, visibility: e.visibility, actorOrgId: e.actor_org_id, actorUserId: e.actor_user_id, payload: e.payload, createdAt: e.created_at.toISOString(),
        })),
        quotes: quotes.map(toQuote),
      };
    });
  }

  // -------------------------------------------------------------------------
  @Post()
  @HttpCode(201)
  @RequirePermission("case.write")
  @ApiDoc({
    tag: "cases",
    summary: "Open a case (company: in-house; agency: for a client with an active renewals delegation)",
    body: caseCreateSchema,
    responses: {
      201: { description: "Created", schema: caseSchema },
      400: err("invalid_body (e.g. clientOrgId missing for an agency, or given by a company; assignee not a member)"),
      404: err("No active renewals delegation from that client"),
    },
  })
  async create(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const input = parseInput(caseCreateSchema, body);
    const id = uuidv7();
    const row = await this.db
      .run(t, async (c) => {
        const kind = (await c.query<{ kind: string }>("select kind from organisation where id = $1", [t.orgId])).rows[0]?.kind;
        let clientOrg = t.orgId;
        let agencyOrg: string | null = null;
        if (kind === "agency") {
          if (!input.clientOrgId) throw new BadRequestException({ error: "invalid_body", fields: ["clientOrgId"] });
          const ok = (await c.query<{ ok: boolean }>("select app_delegation_active($1, $2, 'renewals') as ok", [t.orgId, input.clientOrgId])).rows[0]?.ok;
          if (!ok) throw new NotFoundException({ error: "not_found" });
          clientOrg = input.clientOrgId;
          agencyOrg = t.orgId;
        } else if (kind === "company") {
          if (input.clientOrgId && input.clientOrgId !== t.orgId) throw new BadRequestException({ error: "invalid_body", fields: ["clientOrgId"] });
        } else {
          throw new ForbiddenException({ error: "forbidden" });
        }
        if (input.assigneeUserId) await this.assertMember(c, t.orgId, input.assigneeUserId);
        const year = Number(qatarToday().slice(0, 4));
        const n = (
          await c.query<{ last: number }>(
            `insert into case_counter (org_id, year, last) values ($1, $2, 1)
             on conflict (org_id, year) do update set last = case_counter.last + 1 returning last`,
            [t.orgId, year],
          )
        ).rows[0]!.last;
        const refNo = `CASE-${year}-${String(n).padStart(4, "0")}`;
        const r = await c.query<CaseRow>(
          `insert into service_case (id, org_id, agency_org_id, ref_no, title, service_type, document_id, employee_id, assignee_user_id, due_on, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11) returning ${CASE_COLS}`,
          [id, clientOrg, agencyOrg, refNo, input.title, input.serviceType, input.documentId ?? null, input.employeeId ?? null, input.assigneeUserId ?? null, input.dueOn ?? null, t.userId],
        );
        const cs = r.rows[0] as CaseRow;
        for (const [i, label] of (input.checklist ?? []).entries()) {
          await c.query("insert into case_checklist_item (org_id, case_id, label, position) values ($1, $2, $3, $4)", [cs.org_id, cs.id, label, i]);
        }
        await this.event(c, cs, t, "created", "shared", { refNo, title: input.title, serviceType: input.serviceType });
        return cs;
      })
      .catch((e: { code?: string; constraint?: string }) => {
        if (e.code === "23503") {
          const field = e.constraint?.includes("document") ? "documentId" : e.constraint?.includes("employee") ? "employeeId" : "assigneeUserId";
          throw new BadRequestException({ error: "invalid_body", fields: [field] });
        }
        throw e;
      });
    await this.record(t, row, "case.create");
    return toCase(row);
  }

  private async assertMember(c: PoolClient, orgId: string, userId: string) {
    const m = await c.query("select 1 from membership where org_id = $1 and user_id = $2 and status = 'active'", [orgId, userId]);
    if (!m.rowCount) throw new BadRequestException({ error: "invalid_body", fields: ["assigneeUserId"] });
  }

  /**
   * Loads the case for a change by the caller's org; only the handler may change it. Visibility and
   * the handler are checked with a plain read first: SELECT … FOR UPDATE also applies the UPDATE policy,
   * so for a client looking at an agency's case it would return nothing and hide the real reason.
   */
  private async loadForHandler(c: PoolClient, orgId: string, id: string, version?: number): Promise<CaseRow> {
    const seen = await this.load(c, id);
    if (handlerOf(seen) !== orgId) throw new ForbiddenException({ error: "not_handler" });
    const cs = await this.load(c, id, true);
    if (version !== undefined && cs.version !== version) throw new ConflictException({ error: "version_conflict" });
    return cs;
  }

  /**
   * The handler may make any allowed transition. The client company may cancel an agency's case once
   * that agency no longer holds an active renewals delegation (otherwise the case could never close).
   */
  private async loadForStatus(c: PoolClient, orgId: string, id: string, version: number, to: CaseStatus): Promise<CaseRow> {
    const seen = await this.load(c, id);
    if (handlerOf(seen) !== orgId) {
      const orphaned =
        seen.org_id === orgId && seen.agency_org_id !== null &&
        !(await c.query<{ ok: boolean }>("select app_delegation_active($1, $2, 'renewals') as ok", [seen.agency_org_id, seen.org_id])).rows[0]?.ok;
      if (!orphaned || to !== "cancelled") throw new ForbiddenException({ error: "not_handler" });
    }
    const cs = await this.load(c, id, true);
    if (cs.version !== version) throw new ConflictException({ error: "version_conflict" });
    return cs;
  }

  @Patch(":caseId")
  @RequirePermission("case.write")
  @ApiDoc({
    tag: "cases",
    summary: "Update title, due date or assignee (handler only; version required)",
    body: casePatchSchema,
    responses: { 200: { description: "Updated", schema: caseSchema }, 403: err("not_handler"), 404: err("Not found"), 409: err("version_conflict") },
  })
  async update(@Req() req: AppRequest, @Param("caseId") caseId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(caseId);
    const { version, ...changes } = parseInput(casePatchSchema, body);
    const row = await this.db.run(t, async (c) => {
      const cs = await this.loadForHandler(c, t.orgId, id, version);
      if (changes.assigneeUserId) await this.assertMember(c, t.orgId, changes.assigneeUserId);
      const sets: string[] = [];
      const params: unknown[] = [id, t.userId];
      const set = (col: string, v: unknown) => {
        params.push(v);
        sets.push(`${col} = $${params.length}`);
      };
      if (changes.title !== undefined) set("title", changes.title);
      if (changes.dueOn !== undefined) set("due_on", changes.dueOn);
      if (changes.assigneeUserId !== undefined) set("assignee_user_id", changes.assigneeUserId);
      const r = await c.query<CaseRow>(
        `update service_case set ${[...sets, "version = version + 1", "updated_at = now()", "updated_by = $2"].join(", ")} where id = $1 returning ${CASE_COLS}`,
        params,
      );
      const updated = r.rows[0] as CaseRow;
      if (changes.assigneeUserId !== undefined) await this.event(c, cs, t, "assigned", "internal", { assigneeUserId: changes.assigneeUserId });
      if (changes.title !== undefined || changes.dueOn !== undefined) await this.event(c, cs, t, "updated", "shared", { title: changes.title, dueOn: changes.dueOn });
      return updated;
    });
    await this.record(t, row, "case.update");
    return toCase(row);
  }

  @Post(":caseId/status")
  @HttpCode(200)
  @RequirePermission("case.write")
  @ApiDoc({
    tag: "cases",
    summary: "Move a case to another status (handler only); completing a renewal can record the new expiry date",
    description:
      "Transitions: new → awaiting_documents | in_progress | cancelled; awaiting_documents → in_progress | cancelled; " +
      "in_progress → awaiting_documents | submitted | cancelled; submitted → in_progress | completed | cancelled. " +
      "newExpiresOn (only with completed, and only for a case linked to a document) updates the document and re-plans its reminders in the same transaction.",
    body: caseStatusSchema,
    responses: {
      200: { description: "Updated", schema: caseSchema },
      400: err("invalid_transition, or newExpiresOn without a linked document"),
      403: err("not_handler"),
      409: err("version_conflict or document_unavailable"),
    },
  })
  async status(@Req() req: AppRequest, @Param("caseId") caseId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(caseId);
    const input = parseInput(caseStatusSchema, body);
    const row = await this.db.run(t, async (c) => {
      const cs = await this.loadForStatus(c, t.orgId, id, input.version, input.status);
      if (!CASE_TRANSITIONS[cs.status].includes(input.status)) throw new BadRequestException({ error: "invalid_transition", from: cs.status, to: input.status });
      if (input.newExpiresOn && (input.status !== "completed" || !cs.document_id)) throw new BadRequestException({ error: "invalid_body", fields: ["newExpiresOn"] });
      const closing = input.status === "completed" || input.status === "cancelled";
      const r = await c.query<CaseRow>(
        `update service_case set status = $2, closed_at = ${closing ? "now()" : "null"}, version = version + 1, updated_at = now(), updated_by = $3
          where id = $1 returning ${CASE_COLS}`,
        [id, input.status, t.userId],
      );
      await this.event(c, cs, t, "status", "shared", { from: cs.status, to: input.status, note: input.note });
      if (input.newExpiresOn && cs.document_id) {
        await this.event(c, cs, t, "document_renewed", "shared", { documentId: cs.document_id, newExpiresOn: input.newExpiresOn });
        await this.renewDocument(c, t, cs, input.newExpiresOn);
      }
      return r.rows[0] as CaseRow;
    });
    await this.record(t, row, `case.${input.status === "completed" ? "complete" : "status"}`);
    return toCase(row);
  }

  /**
   * Updates the renewed document's expiry and re-plans its reminders. For an agency this switches the
   * transaction into a delegated session on the client (RLS re-checks the delegation); it runs last,
   * after every case-side statement.
   */
  private async renewDocument(c: PoolClient, t: { userId: string; orgId: string }, cs: CaseRow, newExpiresOn: string) {
    if (cs.agency_org_id) {
      const d = (
        await c.query<{ id: string }>(
          "select id from delegation where agency_org_id = $1 and client_org_id = $2 and revoked_at is null and (expires_at is null or expires_at > now())",
          [cs.agency_org_id, cs.org_id],
        )
      ).rows[0];
      if (!d) throw new ConflictException({ error: "document_unavailable" });
      await c.query("select set_config('app.org_id', $1, true), set_config('app.delegation_id', $2, true)", [cs.org_id, d.id]);
    }
    const u = await c.query(
      "update document set expires_on = $3, version = version + 1, updated_at = now(), updated_by = $4 where org_id = $1 and id = $2 and archived_at is null",
      [cs.org_id, cs.document_id, newExpiresOn, t.userId],
    );
    if (!u.rowCount) throw new ConflictException({ error: "document_unavailable" });
    await c.query("select app_plan_reminders($1, $2)", [cs.document_id, qatarToday()]);
  }

  @Post(":caseId/comments")
  @HttpCode(201)
  @RequirePermission("case.write")
  @ApiDoc({
    tag: "cases",
    summary: "Comment on a case (internal = only your organisation sees it; the client's comments are always shared)",
    body: caseCommentSchema,
    responses: { 201: { description: "Added" }, 404: err("Not found") },
  })
  async comment(@Req() req: AppRequest, @Param("caseId") caseId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(caseId);
    const input = parseInput(caseCommentSchema, body);
    await this.db.run(t, async (c) => {
      const cs = await this.load(c, id);
      const visibility = handlerOf(cs) === t.orgId ? input.visibility : "shared";
      await this.event(c, cs, t, "comment", visibility, { body: input.body });
    });
    return { ok: true };
  }

  @Post(":caseId/checklist/:itemId")
  @HttpCode(200)
  @RequirePermission("case.write")
  @ApiDoc({ tag: "cases", summary: "Tick or untick a checklist item (handler only)", body: checklistToggleSchema, responses: { 200: { description: "OK" }, 403: err("not_handler"), 404: err("Not found") } })
  async checklist(@Req() req: AppRequest, @Param("caseId") caseId: string, @Param("itemId") itemId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(caseId);
    const item = pathId(itemId);
    const { done } = parseInput(checklistToggleSchema, body);
    await this.db.run(t, async (c) => {
      const cs = await this.loadForHandler(c, t.orgId, id);
      const r = await c.query<{ label: string }>(
        `update case_checklist_item set done_at = ${done ? "coalesce(done_at, now())" : "null"}, done_by = ${done ? "$3" : "null"}
          where case_id = $1 and id = $2 returning label`,
        done ? [id, item, t.userId] : [id, item],
      );
      if (!r.rowCount) throw new NotFoundException({ error: "not_found" });
      await this.event(c, cs, t, "checklist", "shared", { itemId: item, label: r.rows[0]!.label, done });
    });
    return { ok: true };
  }

  // -------------------------------------------------------------------------
  @Post(":caseId/quotes")
  @HttpCode(201)
  @RequirePermission("case.write")
  @ApiDoc({
    tag: "cases",
    summary: "Send a quote to the client (agency handler only); a previously open quote is withdrawn",
    description: "Agency fee and government fee are kept separate. Amounts in QAR, at most 2 decimals.",
    body: quoteCreateSchema,
    responses: { 201: { description: "Sent", schema: quoteSchema }, 403: err("not_handler (only the agency handling the case sends quotes)"), 409: err("case_closed") },
  })
  async quote(@Req() req: AppRequest, @Param("caseId") caseId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(caseId);
    const input = parseInput(quoteCreateSchema, body);
    const { cs, quote } = await this.db.run(t, async (c) => {
      const cs = await this.loadForHandler(c, t.orgId, id);
      if (!cs.agency_org_id) throw new ForbiddenException({ error: "not_handler" });
      if (cs.closed_at) throw new ConflictException({ error: "case_closed" });
      const withdrawn = await c.query<{ id: string }>("update case_quote set status = 'withdrawn', decided_at = now(), decided_by = $2 where case_id = $1 and status = 'sent' returning id", [id, t.userId]);
      if (withdrawn.rowCount) await this.event(c, cs, t, "quote_withdrawn", "shared", { quoteId: withdrawn.rows[0]!.id });
      const q = (
        await c.query<QuoteRow>(
          `insert into case_quote (org_id, case_id, agency_org_id, agency_fee, government_fee, note, sent_by)
           values ($1, $2, $3, $4, $5, $6, $7) returning id, agency_fee, government_fee, currency, note, status, sent_at, decided_at`,
          [cs.org_id, cs.id, cs.agency_org_id, input.agencyFee, input.governmentFee, input.note ?? null, t.userId],
        )
      ).rows[0] as QuoteRow;
      await this.event(c, cs, t, "quote_sent", "shared", { quoteId: q.id, agencyFee: input.agencyFee, governmentFee: input.governmentFee });
      return { cs, quote: q };
    });
    await this.record(t, cs, "case.quote_send");
    return toQuote(quote);
  }

  @Post(":caseId/quotes/:quoteId/decision")
  @HttpCode(200)
  @RequirePermission("case.approve")
  @ApiDoc({
    tag: "cases",
    summary: "Approve or reject the open quote (client company only; audited in both organisations' logs)",
    body: quoteDecisionSchema,
    responses: { 200: { description: "Decided", schema: quoteSchema }, 403: err("not_client"), 404: err("Not found"), 409: err("quote_not_open or case_closed") },
  })
  async decide(@Req() req: AppRequest, @Param("caseId") caseId: string, @Param("quoteId") quoteId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(caseId);
    const qid = pathId(quoteId);
    const { decision } = parseInput(quoteDecisionSchema, body);
    const { cs, quote } = await this.db.run(t, async (c) => {
      // No case lock: the client may read but not update an agency's case. The quote update below is
      // conditional on status = 'sent', so concurrent decisions cannot both succeed.
      const cs = await this.load(c, id);
      if (cs.org_id !== t.orgId || !cs.agency_org_id) throw new ForbiddenException({ error: "not_client" });
      if (cs.closed_at) throw new ConflictException({ error: "case_closed" });
      const q = (
        await c.query<QuoteRow>(
          `update case_quote set status = $3, decided_by = $4, decided_at = now()
            where case_id = $1 and id = $2 and status = 'sent'
           returning id, agency_fee, government_fee, currency, note, status, sent_at, decided_at`,
          [id, qid, decision, t.userId],
        )
      ).rows[0];
      if (!q) {
        const exists = await c.query("select 1 from case_quote where case_id = $1 and id = $2", [id, qid]);
        if (exists.rowCount) throw new ConflictException({ error: "quote_not_open" });
        throw new NotFoundException({ error: "not_found" });
      }
      await this.event(c, cs, t, decision === "approved" ? "quote_approved" : "quote_rejected", "shared", { quoteId: qid });
      return { cs, quote: q };
    });
    // Both sides' logs: the client decided, and the agency's record shows it.
    for (const orgId of [cs.org_id, cs.agency_org_id as string]) {
      await this.audit.record({ actorUserId: t.userId, orgId, action: `case.quote_${decision === "approved" ? "approve" : "reject"}`, resourceType: "case_quote", resourceId: qid, outcome: "allowed", requestId: t.requestId });
    }
    return toQuote(quote);
  }
}
