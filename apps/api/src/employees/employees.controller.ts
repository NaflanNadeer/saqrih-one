import { Body, ConflictException, Controller, Get, Header, HttpCode, NotFoundException, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { toCsv } from "@saqrih/spreadsheet";
import {
  employeeCreateSchema,
  employeeListQuerySchema,
  employeePageSchema,
  employeePatchSchema,
  employeeSchema,
  errorResponseSchema,
  unitCreateSchema,
  unitListSchema,
  unitSchema,
} from "@saqrih/validation";
import { v7 as uuidv7 } from "uuid";
import { AuditService } from "../audit/audit.service";
import { PermissionGuard, RequirePermission, TenantGuard } from "../auth/guards";
import { DbService } from "../db/db.service";
import { type AppRequest, requireTenant } from "../http/request";
import { parseInput, pathId } from "../http/validate";
import { ApiDoc } from "../openapi/api-doc";
import { EMPLOYEE_COLUMNS, type EmployeeRow, WRITABLE, mapEmployeeDbError, toEmployee } from "./employee.mapper";

const err = (description: string) => ({ description, schema: errorResponseSchema });

const encodeCursor = (staffNoLower: string) => Buffer.from(staffNoLower, "utf8").toString("base64url");
const decodeCursor = (c: string) => Buffer.from(c, "base64url").toString("utf8");

@Controller("orgs/:orgId")
@UseGuards(TenantGuard, PermissionGuard)
export class EmployeesController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Get("employees")
  @RequirePermission("employee.read")
  @ApiDoc({
    tag: "employees",
    summary: "List employees (keyset pagination by staff number; audited)",
    query: employeeListQuerySchema,
    responses: { 200: { description: "A page of employees", schema: employeePageSchema }, 400: err("Invalid query") },
  })
  async list(@Req() req: AppRequest, @Query() query: unknown) {
    const t = requireTenant(req);
    const q = parseInput(employeeListQuerySchema, query, "invalid_query");
    const where = ["org_id = $1"];
    const params: unknown[] = [t.orgId];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replace("?", `$${params.length}`));
    };
    if (q.q) {
      params.push(q.q.toLowerCase());
      const p = `$${params.length}`;
      where.push(`(position(${p} in lower(full_name)) > 0 or position(${p} in lower(staff_no)) > 0)`);
    }
    if (q.status) add("status = ?", q.status);
    if (q.branchId) add("branch_id = ?", q.branchId);
    if (q.departmentId) add("department_id = ?", q.departmentId);
    if (q.after) add("lower(staff_no) > ?", decodeCursor(q.after));
    params.push(q.limit + 1);
    const rows = await this.db.run(t, async (c) =>
      (await c.query<EmployeeRow>(
        `select ${EMPLOYEE_COLUMNS} from employee where ${where.join(" and ")} order by lower(staff_no) limit $${params.length}`,
        params,
      )).rows,
    );
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "employee.list", resourceType: "organisation",
      resourceId: t.orgId, outcome: "allowed", requestId: t.requestId,
    });
    return { items: page.map(toEmployee), next: rows.length > q.limit && last ? encodeCursor(last.staff_no.toLowerCase()) : null };
  }

  @Get("employees/:employeeId")
  @RequirePermission("employee.read")
  @ApiDoc({ tag: "employees", summary: "One employee (audited)", responses: { 200: { description: "OK", schema: employeeSchema }, 404: err("Not found") } })
  async get(@Req() req: AppRequest, @Param("employeeId") employeeId: string) {
    const t = requireTenant(req);
    const id = pathId(employeeId);
    const row = await this.db.run(t, async (c) =>
      (await c.query<EmployeeRow>(`select ${EMPLOYEE_COLUMNS} from employee where org_id = $1 and id = $2`, [t.orgId, id])).rows[0],
    );
    if (!row) throw new NotFoundException({ error: "not_found" });
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "employee.read", resourceType: "employee",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return toEmployee(row);
  }

  @Post("employees")
  @HttpCode(201)
  @RequirePermission("employee.write")
  @ApiDoc({
    tag: "employees",
    summary: "Create an employee record",
    body: employeeCreateSchema,
    responses: { 201: { description: "Created", schema: employeeSchema }, 400: err("Invalid body"), 409: err("Staff number already used") },
  })
  async create(@Req() req: AppRequest, @Body() body: unknown) {
    const t = requireTenant(req);
    const input = parseInput(employeeCreateSchema, body);
    const id = uuidv7();
    const fields = Object.entries(input).filter(([k, v]) => v !== undefined && k in WRITABLE);
    const cols = ["id", "org_id", "created_by", "updated_by", ...fields.map(([k]) => WRITABLE[k] as string)];
    const vals = [id, t.orgId, t.userId, t.userId, ...fields.map(([, v]) => v)];
    const row = await this.db
      .run(t, async (c) =>
        (await c.query<EmployeeRow>(
          `insert into employee (${cols.join(", ")}) values (${vals.map((_, i) => `$${i + 1}`).join(", ")}) returning ${EMPLOYEE_COLUMNS}`,
          vals,
        )).rows[0],
      )
      .catch(mapEmployeeDbError);
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "employee.create", resourceType: "employee",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return toEmployee(row as EmployeeRow);
  }

  @Patch("employees/:employeeId")
  @RequirePermission("employee.write")
  @ApiDoc({
    tag: "employees",
    summary: "Update an employee record (optimistic concurrency on `version`)",
    body: employeePatchSchema,
    responses: {
      200: { description: "Updated", schema: employeeSchema },
      400: err("Invalid body"),
      404: err("Not found"),
      409: err("version_conflict or staff_no_taken"),
    },
  })
  async update(@Req() req: AppRequest, @Param("employeeId") employeeId: string, @Body() body: unknown) {
    const t = requireTenant(req);
    const id = pathId(employeeId);
    const { version, ...changes } = parseInput(employeePatchSchema, body);
    const fields = Object.entries(changes).filter(([k, v]) => v !== undefined && k in WRITABLE);
    const params: unknown[] = [t.orgId, id, version, t.userId, ...fields.map(([, v]) => v)];
    const sets = fields.map(([k], i) => `${WRITABLE[k]} = $${i + 5}`);
    const row = await this.db
      .run(t, async (c) => {
        const r = await c.query<EmployeeRow>(
          `update employee set ${[...sets, "version = version + 1", "updated_at = now()", "updated_by = $4"].join(", ")}
            where org_id = $1 and id = $2 and version = $3 returning ${EMPLOYEE_COLUMNS}`,
          params,
        );
        if (r.rows[0]) return r.rows[0];
        const exists = await c.query("select 1 from employee where org_id = $1 and id = $2", [t.orgId, id]);
        if (exists.rowCount) throw new ConflictException({ error: "version_conflict" });
        throw new NotFoundException({ error: "not_found" });
      })
      .catch(mapEmployeeDbError);
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "employee.update", resourceType: "employee",
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return toEmployee(row);
  }
}

/** Branches and departments: the org structure employees are filed under. */
@Controller("orgs/:orgId")
@UseGuards(TenantGuard, PermissionGuard)
export class StructureController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  private async list(req: AppRequest, table: "branch" | "department") {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) =>
      (await c.query<{ id: string; name: string }>(`select id, name from ${table} where org_id = $1 order by lower(name)`, [t.orgId])).rows,
    );
    return { items: rows };
  }

  private async create(req: AppRequest, body: unknown, table: "branch" | "department") {
    const t = requireTenant(req);
    const { name } = parseInput(unitCreateSchema, body);
    const id = uuidv7();
    try {
      await this.db.run(t, (c) => c.query(`insert into ${table} (id, org_id, name) values ($1, $2, $3)`, [id, t.orgId, name]));
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw new ConflictException({ error: "name_taken" });
      throw e;
    }
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: `structure.create`, resourceType: table,
      resourceId: id, outcome: "allowed", requestId: t.requestId,
    });
    return { id, name };
  }

  @Get("branches")
  @RequirePermission("employee.read")
  @ApiDoc({ tag: "structure", summary: "List branches", responses: { 200: { description: "OK", schema: unitListSchema } } })
  branches(@Req() req: AppRequest) {
    return this.list(req, "branch");
  }

  @Post("branches")
  @HttpCode(201)
  @RequirePermission("structure.manage")
  @ApiDoc({
    tag: "structure",
    summary: "Create a branch",
    body: unitCreateSchema,
    responses: { 201: { description: "Created", schema: unitSchema }, 409: err("Name already used") },
  })
  createBranch(@Req() req: AppRequest, @Body() body: unknown) {
    return this.create(req, body, "branch");
  }

  @Get("departments")
  @RequirePermission("employee.read")
  @ApiDoc({ tag: "structure", summary: "List departments", responses: { 200: { description: "OK", schema: unitListSchema } } })
  departments(@Req() req: AppRequest) {
    return this.list(req, "department");
  }

  @Post("departments")
  @HttpCode(201)
  @RequirePermission("structure.manage")
  @ApiDoc({
    tag: "structure",
    summary: "Create a department",
    body: unitCreateSchema,
    responses: { 201: { description: "Created", schema: unitSchema }, 409: err("Name already used") },
  })
  createDepartment(@Req() req: AppRequest, @Body() body: unknown) {
    return this.create(req, body, "department");
  }
}

/** Exports. CSV only in M2; every cell is formula-neutralised (threat T6) and the export is audited. */
@Controller("orgs/:orgId/exports")
@UseGuards(TenantGuard, PermissionGuard)
export class ExportsController {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
  ) {}

  @Get("employees.csv")
  @RequirePermission("employee.export")
  @Header("Content-Type", "text/csv; charset=utf-8")
  @Header("Content-Disposition", 'attachment; filename="employees.csv"')
  @ApiDoc({
    tag: "employees",
    summary: "Export all employees as CSV (formula-injection safe; audited)",
    responses: { 200: { description: "CSV file, UTF-8 with BOM", contentType: "text/csv" } },
  })
  async employees(@Req() req: AppRequest) {
    const t = requireTenant(req);
    const rows = await this.db.run(t, async (c) =>
      (await c.query<Record<string, string | null>>(
        `select e.staff_no, e.full_name, e.nationality, e.job_title, b.name as branch, d.name as department,
                e.joined_on, e.left_on, e.status, e.work_email, e.phone
           from employee e
           left join branch b on b.id = e.branch_id and b.org_id = e.org_id
           left join department d on d.id = e.department_id and d.org_id = e.org_id
          where e.org_id = $1
          order by lower(e.staff_no)`,
        [t.orgId],
      )).rows,
    );
    await this.audit.record({
      actorUserId: t.userId, orgId: t.orgId, action: "employee.export", resourceType: "organisation",
      resourceId: t.orgId, outcome: "allowed", requestId: t.requestId,
    });
    const header = ["Staff No", "Full Name", "Nationality", "Job Title", "Branch", "Department", "Joined On", "Left On", "Status", "Work Email", "Phone"];
    const keys = ["staff_no", "full_name", "nationality", "job_title", "branch", "department", "joined_on", "left_on", "status", "work_email", "phone"];
    return toCsv(header, rows.map((r) => keys.map((k) => r[k])));
  }
}
