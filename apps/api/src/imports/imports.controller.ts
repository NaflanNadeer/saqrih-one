import { createHash } from "node:crypto";
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  PayloadTooLargeException,
  Post,
  Req,
  UnsupportedMediaTypeException,
  UseGuards,
} from "@nestjs/common";
import { SheetError, readSheet, toCsv } from "@saqrih/spreadsheet";
import {
  errorResponseSchema,
  importBatchSchema,
  importCommitSchema,
  importPreviewResponseSchema,
  importPreviewSchema,
  importRollbackSchema,
  importUploadResponseSchema,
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
import { type Columns, ISSUE_MESSAGES, type RowIssue, detectFileDateFormat, suggestColumns, validateRow } from "./employee-import";

/** Upload media types. The real format is decided by content (magic bytes), never by this header. */
export const IMPORT_CONTENT_TYPES = [
  "text/csv",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/octet-stream",
];
export const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
const CHUNK = 2_000;

const err = (description: string) => ({ description, schema: errorResponseSchema });

interface BatchRow {
  id: string;
  status: "uploaded" | "validated" | "committed" | "rolled_back";
  file_format: "csv" | "xlsx";
  file_name: string | null;
  row_count: number;
  headers: string[];
  date1904: boolean;
  options: { columns: Columns; dateFormat: string; onExisting: string; dateFormatChosen?: boolean } | null;
  summary: { total: number; create: number; update: number; skip: number; error: number; blockers: string[]; dateFormat?: { used: string; ambiguous: boolean } } | null;
  created_at: Date;
}

const BATCH_COLS = "id, status, file_format, file_name, row_count, headers, date1904, options, summary, created_at";

function toBatch(b: BatchRow) {
  const s = b.summary;
  return {
    id: b.id,
    status: b.status,
    format: b.file_format,
    fileName: b.file_name,
    rowCount: b.row_count,
    headers: b.headers,
    createdAt: b.created_at.toISOString(),
    summary: s ? { total: s.total, create: s.create, update: s.update, skip: s.skip, error: s.error } : null,
    // So a client can resume the wizard at any step: the mapping it would suggest, the options of the
    // latest preview, and why a commit is blocked (if it is).
    suggestedColumns: suggestColumns(b.headers),
    options: b.options
      ? { columns: b.options.columns, dateFormat: b.options.dateFormat, onExisting: b.options.onExisting, dateFormatChosen: b.options.dateFormatChosen === true }
      : null,
    blockers: s?.blockers ?? [],
    // How the latest preview read dates, so the wizard can say so (an expiry misread as MM/DD is a compliance error).
    dateFormat: s?.dateFormat ? { used: s.dateFormat.used, ambiguous: s.dateFormat.ambiguous } : null,
  };
}


const chunks = <T>(items: T[]): T[][] => Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) => items.slice(i * CHUNK, (i + 1) * CHUNK));

/**
 * Bulk-updates import_row from an array of { row, ...values } objects, CHUNK rows per statement.
 * The JSON is decoded once into typed columns (jsonb_to_recordset), and each statement is bounded to
 * the chunk's row-number range. Both matter: with stale statistics the planner can pick a nested loop
 * that re-parses the whole JSON array for every import row, which took ~55 s for 2,000 rows in testing.
 */
async function updateRows(
  c: PoolClient,
  orgId: string,
  batchId: string,
  items: { row: number }[],
  recordDef: string,
  setSql: string,
): Promise<void> {
  for (const part of chunks(items)) {
    const rows = part.map((p) => p.row);
    await c.query(
      `update import_row r set ${setSql}
         from jsonb_to_recordset($3::jsonb) as x("row" int, ${recordDef})
        where r.org_id = $1 and r.batch_id = $2 and r.row_no between $4 and $5 and r.row_no = x."row"`,
      [orgId, batchId, JSON.stringify(part), Math.min(...rows), Math.max(...rows)],
    );
  }
}

@Controller("orgs/:orgId/employee-imports")
@UseGuards(TenantGuard, PermissionGuard)
export class EmployeeImportsController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  private async loadBatch(c: PoolClient, orgId: string, id: string, lock = false): Promise<BatchRow> {
    const r = await c.query<BatchRow>(
      `select ${BATCH_COLS} from import_batch where org_id = $1 and id = $2 and kind = 'employees'${lock ? " for update" : ""}`,
      [orgId, id],
    );
    const b = r.rows[0];
    if (!b) throw new NotFoundException({ error: "not_found" });
    return b;
  }

  // -------------------------------------------------------------------------
  @Post()
  @HttpCode(201)
  @RequirePermission("employee.import")
  @ApiDoc({
    tag: "imports",
    summary: "Upload a CSV or XLSX employee file (nothing is written to employees yet)",
    description:
      "Send the file as the raw request body. Limits: 5 MB, 10,000 data rows, 100 columns, 1,000 characters per cell. " +
      "The first non-empty row is the header row. Optional header X-File-Name (URI-encoded) is kept for display.",
    binaryBody: { contentTypes: IMPORT_CONTENT_TYPES, description: "The spreadsheet file" },
    responses: {
      201: { description: "Uploaded; suggested column mapping and a 3-row sample", schema: importUploadResponseSchema },
      400: err("invalid_file with a stable `code` (e.g. invalid_encoding, too_many_rows, no_data_rows)"),
      413: err("File larger than 5 MB"),
      415: err("Body is not a supported file type"),
    },
  })
  async upload(@Req() req: AppRequest, @Body() body: unknown, @Headers("x-file-name") fileNameHeader?: string) {
    const t = requireTenant(req);
    if (!Buffer.isBuffer(body)) throw new UnsupportedMediaTypeException({ error: "unsupported_media_type" });
    if (body.length > IMPORT_MAX_BYTES) throw new PayloadTooLargeException({ error: "payload_too_large" });
    let sheet;
    try {
      sheet = readSheet(body);
    } catch (e) {
      if (e instanceof SheetError) throw new BadRequestException({ error: "invalid_file", code: e.code });
      throw e;
    }
    const headerIdx = sheet.rows.findIndex((r) => r.some((c) => c.trim() !== ""));
    if (headerIdx < 0) throw new BadRequestException({ error: "invalid_file", code: "empty_file" });
    const headers = (sheet.rows[headerIdx] ?? []).map((h) => h.trim());
    const data = sheet.rows
      .slice(headerIdx + 1)
      .map((cells, i) => ({ rowNo: headerIdx + 2 + i, cells }))
      .filter((r) => r.cells.some((c) => c.trim() !== ""));
    if (data.length === 0) throw new BadRequestException({ error: "invalid_file", code: "no_data_rows" });

    const id = uuidv7();
    const sha = createHash("sha256").update(body).digest();
    const { batch, previous } = await this.db.run(t, async (c) => {
      const b = await c.query<BatchRow>(
        `insert into import_batch (id, org_id, kind, status, file_format, file_name, file_sha256, date1904, header_row, headers, row_count, created_by)
         values ($1, $2, 'employees', 'uploaded', $3, $4, $5, $6, $7, $8, $9, $10) returning ${BATCH_COLS}`,
        [id, t.orgId, sheet.format, cleanFileName(fileNameHeader), sha, sheet.date1904, headerIdx + 1, headers, data.length, t.userId],
      );
      for (const part of chunks(data)) {
        await c.query(
          `insert into import_row (org_id, batch_id, row_no, cells)
           select $1, $2, (x->>0)::int,
                  array(select v from jsonb_array_elements_text(x->1) with ordinality as t(v, i) order by i)
             from jsonb_array_elements($3::jsonb) as x`,
          [t.orgId, id, JSON.stringify(part.map((r) => [r.rowNo, r.cells]))],
        );
      }
      const prev = await c.query<{ id: string }>(
        "select id from import_batch where org_id = $1 and file_sha256 = $2 and status = 'committed' order by committed_at desc limit 1",
        [t.orgId, sha],
      );
      return { batch: b.rows[0] as BatchRow, previous: prev.rows[0]?.id ?? null };
    });
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "import.upload", resourceType: "import_batch",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return {
      ...toBatch(batch),
      suggestedColumns: suggestColumns(headers),
      sample: data.slice(0, 3).map((r) => r.cells),
      previouslyCommittedImportId: previous,
    };
  }

  // -------------------------------------------------------------------------
  @Get()
  @RequirePermission("employee.import")
  @ApiDoc({ tag: "imports", summary: "Import history (latest 50)", responses: { 200: { description: "OK", schema: z.object({ items: z.array(importBatchSchema) }) } } })
  async list(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) =>
      (await c.query<BatchRow>(`select ${BATCH_COLS} from import_batch where org_id = $1 order by created_at desc limit 50`, [t.orgId])).rows,
    );
    return { items: rows.map(toBatch) };
  }

  @Get(":importId")
  @RequirePermission("employee.import")
  @ApiDoc({ tag: "imports", summary: "One import batch", responses: { 200: { description: "OK", schema: importBatchSchema }, 404: err("Not found") } })
  async get(@Req() req: AppRequest, @Param("importId") importId: string) {
    const t = requireTenant(req);
    const id = pathId(importId);
    return toBatch(await this.db.run(t, (c) => this.loadBatch(c, t.orgId, id)));
  }

  // -------------------------------------------------------------------------
  @Post(":importId/preview")
  @HttpCode(200)
  @RequirePermission("employee.import")
  @ApiDoc({
    tag: "imports",
    summary: "Map columns and validate every row; nothing is written to employees",
    description:
      "Existing staff numbers are skipped unless onExisting is \"update\". In update mode only non-empty mapped cells " +
      "change the record. If every date could be day-first or month-first, dateFormat must be given explicitly.",
    body: importPreviewSchema,
    responses: {
      200: { description: "Validation result (first 200 issues)", schema: importPreviewResponseSchema },
      400: err("Invalid body"),
      404: err("Not found"),
      409: err("invalid_state: already committed or rolled back"),
    },
  })
  async preview(@Req() req: AppRequest, @Param("importId") importId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(importId);
    const input = parseInput(importPreviewSchema, body);
    const result = await this.db.run(t, async (c) => {
      const batch = await this.loadBatch(c, t.orgId, id, true);
      if (batch.status !== "uploaded" && batch.status !== "validated") throw new ConflictException({ error: "invalid_state" });
      const columns = input.columns as Columns;
      const outOfRange = Object.entries(columns).filter(([, i]) => i !== undefined && i >= batch.headers.length);
      if (outOfRange.length) throw new BadRequestException({ error: "invalid_body", fields: outOfRange.map(([f]) => `columns.${f}`) });

      const rows = (
        await c.query<{ row_no: number; cells: string[] }>("select row_no, cells from import_row where org_id = $1 and batch_id = $2 order by row_no", [
          t.orgId,
          id,
        ])
      ).rows;
      const existing = new Map(
        (
          await c.query<{ id: string; k: string; version: number; joined_on: string | null; left_on: string | null }>(
            "select id, lower(staff_no) as k, version, joined_on, left_on from employee where org_id = $1",
            [t.orgId],
          )
        ).rows.map((e) => [e.k, e]),
      );
      const lookup = async (table: "branch" | "department") =>
        new Map(
          (await c.query<{ id: string; k: string }>(`select id, lower(name) as k from ${table} where org_id = $1`, [t.orgId])).rows.map((r) => [r.k, r.id]),
        );
      const [branches, departments] = [await lookup("branch"), await lookup("department")];

      const detected = detectFileDateFormat(rows.map((r) => r.cells), columns);
      const blockers: string[] = [];
      if (!input.dateFormat && detected.ambiguous) blockers.push("date_format_ambiguous");
      if (!input.dateFormat && detected.format === null) blockers.push("date_format_inconsistent");
      const dateFormat = input.dateFormat ?? detected.format ?? "DMY";

      const seen = new Set<string>();
      const counts = { create: 0, update: 0, skip: 0, error: 0 };
      const issues: { row: number; field: string; code: string }[] = [];
      const outcomes = rows.map((r) => {
        const { parsed, issues: rowIssues } = validateRow(r.cells, { columns, dateFormat, date1904: batch.date1904, branches, departments });
        const all: RowIssue[] = [...rowIssues];
        let action: "create" | "update" | "skip" | "error" = "error";
        let employeeId: string | null = null;
        let targetVersion: number | null = null;
        if (parsed) {
          const key = parsed.staffNo.toLowerCase();
          const ex = existing.get(key);
          if (seen.has(key)) all.push({ field: "staffNo", code: "duplicate_in_file" });
          else if (!ex) action = "create";
          else if (input.onExisting === "skip") action = "skip";
          else {
            const joined = parsed.joinedOn ?? ex.joined_on;
            const left = parsed.leftOn ?? ex.left_on;
            if (joined && left && left < joined) all.push({ field: "leftOn", code: "before_joined" });
            else {
              action = "update";
              employeeId = ex.id;
              targetVersion = ex.version;
            }
          }
          seen.add(key);
        }
        if (all.length) action = "error";
        counts[action] += 1;
        for (const i of all) issues.push({ row: r.row_no, field: i.field, code: i.code });
        return { row: r.row_no, action, errors: all.length ? all : null, parsed: action === "error" ? null : parsed, employeeId, targetVersion };
      });
      if (counts.create + counts.update === 0) blockers.push("nothing_to_import");

      await updateRows(
        c,
        t.orgId,
        id,
        outcomes,
        `action text, errors jsonb, parsed jsonb, "employeeId" uuid, "targetVersion" int`,
        `action = x.action, errors = x.errors, parsed = x.parsed, employee_id = x."employeeId",
         target_version = x."targetVersion", previous = null, result_version = null`,
      );
      const summary = { total: rows.length, ...counts, blockers, dateFormat: { used: dateFormat, ambiguous: detected.ambiguous } };
      await c.query(
        "update import_batch set status = 'validated', options = $3, summary = $4, validated_at = now() where org_id = $1 and id = $2",
        [t.orgId, id, JSON.stringify({ columns, dateFormat, onExisting: input.onExisting, dateFormatChosen: Boolean(input.dateFormat) }), JSON.stringify(summary)],
      );
      return { summary, issues, blockers, dateFormat: summary.dateFormat };
    });
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "import.preview", resourceType: "import_batch",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    const { total, create, update, skip, error } = result.summary;
    return {
      id,
      status: "validated" as const,
      summary: { total, create, update, skip, error },
      dateFormat: result.dateFormat,
      canCommit: result.blockers.length === 0,
      blockers: result.blockers,
      errors: result.issues.slice(0, 200),
    };
  }

  // -------------------------------------------------------------------------
  @Get(":importId/errors.csv")
  @RequirePermission("employee.import")
  @Header("Content-Type", "text/csv; charset=utf-8")
  @Header("Content-Disposition", 'attachment; filename="import-errors.csv"')
  @ApiDoc({
    tag: "imports",
    summary: "Error report for the latest preview, one line per problem (values are not repeated)",
    responses: { 200: { description: "CSV file", contentType: "text/csv" }, 404: err("Not found"), 409: err("invalid_state: not previewed yet") },
  })
  async errors(@Req() req: AppRequest, @Param("importId") importId: string) {
    const t = requireTenant(req);
    const id = pathId(importId);
    const { batch, rows } = await this.db.run(t, async (c) => {
      const b = await this.loadBatch(c, t.orgId, id);
      if (b.status === "uploaded") throw new ConflictException({ error: "invalid_state" });
      const r = await c.query<{ row_no: number; errors: RowIssue[] }>(
        "select row_no, errors from import_row where org_id = $1 and batch_id = $2 and action = 'error' order by row_no",
        [t.orgId, id],
      );
      return { batch: b, rows: r.rows };
    });
    const columns = batch.options?.columns ?? {};
    const lines = rows.flatMap((r) =>
      r.errors.map((i) => {
        const col = columns[i.field as keyof Columns];
        return [r.row_no, col === undefined ? "" : (batch.headers[col] ?? ""), i.field, i.code, ISSUE_MESSAGES[i.code] ?? ""];
      }),
    );
    return toCsv(["Row", "Column", "Field", "Code", "Problem"], lines);
  }

  // -------------------------------------------------------------------------
  @Post(":importId/commit")
  @HttpCode(200)
  @RequirePermission("employee.import")
  @ApiDoc({
    tag: "imports",
    summary: "Write the previewed rows in one transaction",
    description:
      "expected must equal the preview's create/update counts. Rows with errors are skipped only with allowErrors=true. " +
      "If any employee changed since the preview, nothing is written (stale_preview).",
    body: importCommitSchema,
    responses: {
      200: { description: "Committed", schema: z.object({ id: z.string().uuid(), status: z.literal("committed"), created: z.number().int(), updated: z.number().int() }) },
      400: err("Invalid body"),
      404: err("Not found"),
      409: err("invalid_state, preview_blocked, has_errors or stale_preview"),
    },
  })
  async commit(@Req() req: AppRequest, @Param("importId") importId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(importId);
    const input = parseInput(importCommitSchema, body);
    const out = await this.db.run(t, async (c) => {
      const batch = await this.loadBatch(c, t.orgId, id, true);
      if (batch.status !== "validated" || !batch.summary) throw new ConflictException({ error: "invalid_state" });
      const s = batch.summary;
      if (s.blockers.length) throw new ConflictException({ error: "preview_blocked", blockers: s.blockers });
      if (s.create !== input.expected.create || s.update !== input.expected.update) throw new ConflictException({ error: "stale_preview" });
      if (s.error > 0 && !input.allowErrors) throw new ConflictException({ error: "has_errors", errorRows: s.error });

      // Creates: assign ids, then insert every create row in one statement.
      const createRows = (
        await c.query<{ row_no: number }>("select row_no from import_row where org_id = $1 and batch_id = $2 and action = 'create'", [t.orgId, id])
      ).rows;
      await updateRows(
        c,
        t.orgId,
        id,
        createRows.map((r) => ({ row: r.row_no, id: uuidv7() })),
        "id uuid",
        "employee_id = x.id, result_version = 1",
      );
      try {
        await c.query(
          `insert into employee (id, org_id, staff_no, full_name, nationality, job_title, branch_id, department_id,
                                 joined_on, left_on, status, work_email, phone, import_batch_id, created_by, updated_by)
           select r.employee_id, r.org_id, r.parsed->>'staffNo', r.parsed->>'fullName', r.parsed->>'nationality', r.parsed->>'jobTitle',
                  (r.parsed->>'branchId')::uuid, (r.parsed->>'departmentId')::uuid,
                  (r.parsed->>'joinedOn')::date, (r.parsed->>'leftOn')::date,
                  coalesce(r.parsed->>'status', 'active'), r.parsed->>'workEmail', r.parsed->>'phone', r.batch_id, $3, $3
             from import_row r
            where r.org_id = $1 and r.batch_id = $2 and r.action = 'create'`,
          [t.orgId, id, t.userId],
        );
      } catch (e) {
        // A staff number created by someone else since the preview: abort everything.
        if ((e as { code?: string }).code === "23505") throw new ConflictException({ error: "stale_preview" });
        throw e;
      }

      // Updates: every target must still be at the version seen by the preview.
      const locked = await c.query(
        `select e.id from employee e join import_row r on r.employee_id = e.id and r.org_id = e.org_id
          where r.org_id = $1 and r.batch_id = $2 and r.action = 'update' and e.version = r.target_version
          for update of e`,
        [t.orgId, id],
      );
      if ((locked.rowCount ?? 0) !== s.update) throw new ConflictException({ error: "stale_preview" });
      if (s.update > 0) {
        await c.query(
          `update import_row r
              set previous = jsonb_build_object(
                    'fullName', e.full_name, 'nationality', e.nationality, 'jobTitle', e.job_title,
                    'branchId', e.branch_id, 'departmentId', e.department_id, 'joinedOn', e.joined_on,
                    'leftOn', e.left_on, 'status', e.status, 'workEmail', e.work_email, 'phone', e.phone),
                  result_version = e.version + 1
             from employee e
            where r.org_id = $1 and r.batch_id = $2 and r.action = 'update' and e.id = r.employee_id and e.org_id = $1`,
          [t.orgId, id],
        );
        await c.query(
          `update employee e
              set full_name = coalesce(r.parsed->>'fullName', e.full_name),
                  nationality = coalesce(r.parsed->>'nationality', e.nationality),
                  job_title = coalesce(r.parsed->>'jobTitle', e.job_title),
                  branch_id = coalesce((r.parsed->>'branchId')::uuid, e.branch_id),
                  department_id = coalesce((r.parsed->>'departmentId')::uuid, e.department_id),
                  joined_on = coalesce((r.parsed->>'joinedOn')::date, e.joined_on),
                  left_on = coalesce((r.parsed->>'leftOn')::date, e.left_on),
                  status = coalesce(r.parsed->>'status', e.status),
                  work_email = coalesce(r.parsed->>'workEmail', e.work_email),
                  phone = coalesce(r.parsed->>'phone', e.phone),
                  version = e.version + 1, updated_at = now(), updated_by = $3
             from import_row r
            where r.org_id = $1 and r.batch_id = $2 and r.action = 'update' and e.id = r.employee_id and e.org_id = $1`,
          [t.orgId, id, t.userId],
        );
      }
      // Data minimisation: raw cells and parsed values are no longer needed once written.
      await c.query("update import_row set cells = null, parsed = null where org_id = $1 and batch_id = $2", [t.orgId, id]);
      await c.query(
        "update import_batch set status = 'committed', committed_by = $3, committed_at = now() where org_id = $1 and id = $2",
        [t.orgId, id, t.userId],
      );
      return { created: s.create, updated: s.update };
    });
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "import.commit", resourceType: "import_batch",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return { id, status: "committed" as const, ...out };
  }

  // -------------------------------------------------------------------------
  @Post(":importId/rollback")
  @HttpCode(200)
  @RequirePermission("employee.import")
  @ApiDoc({
    tag: "imports",
    summary: "Undo a committed import: delete the rows it created and restore the rows it updated",
    description: "Refused (rollback_conflict) if any affected employee was edited after the commit; nothing is changed in that case.",
    body: importRollbackSchema,
    responses: {
      200: { description: "Rolled back", schema: z.object({ id: z.string().uuid(), status: z.literal("rolled_back") }) },
      404: err("Not found"),
      409: err("invalid_state or rollback_conflict (with the affected row numbers)"),
    },
  })
  async rollback(@Req() req: AppRequest, @Param("importId") importId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(importId);
    parseInput(importRollbackSchema, body);
    await this.db.run(t, async (c) => {
      const batch = await this.loadBatch(c, t.orgId, id, true);
      if (batch.status !== "committed") throw new ConflictException({ error: "invalid_state" });
      const conflicts = await c.query<{ row_no: number }>(
        `select r.row_no from import_row r
           left join employee e on e.id = r.employee_id and e.org_id = r.org_id
          where r.org_id = $1 and r.batch_id = $2 and r.action in ('create', 'update')
            and (e.id is null or e.version <> r.result_version)
          order by r.row_no limit 50`,
        [t.orgId, id],
      );
      if (conflicts.rowCount) throw new ConflictException({ error: "rollback_conflict", rows: conflicts.rows.map((r) => r.row_no) });
      await c.query(
        `delete from employee e using import_row r
          where r.org_id = $1 and r.batch_id = $2 and r.action = 'create' and e.id = r.employee_id and e.org_id = $1`,
        [t.orgId, id],
      );
      await c.query(
        `update employee e
            set full_name = r.previous->>'fullName', nationality = r.previous->>'nationality', job_title = r.previous->>'jobTitle',
                branch_id = (r.previous->>'branchId')::uuid, department_id = (r.previous->>'departmentId')::uuid,
                joined_on = (r.previous->>'joinedOn')::date, left_on = (r.previous->>'leftOn')::date,
                status = r.previous->>'status', work_email = r.previous->>'workEmail', phone = r.previous->>'phone',
                version = e.version + 1, updated_at = now(), updated_by = $3
           from import_row r
          where r.org_id = $1 and r.batch_id = $2 and r.action = 'update' and e.id = r.employee_id and e.org_id = $1`,
        [t.orgId, id, t.userId],
      );
      await c.query(
        "update import_batch set status = 'rolled_back', rolled_back_by = $3, rolled_back_at = now() where org_id = $1 and id = $2",
        [t.orgId, id, t.userId],
      );
    });
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "import.rollback", resourceType: "import_batch",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return { id, status: "rolled_back" as const };
  }
}
