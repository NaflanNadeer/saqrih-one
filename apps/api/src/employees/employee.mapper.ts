import { BadRequestException, ConflictException } from "@nestjs/common";

/** Columns returned for an employee. Keep in sync with employeeSchema in @saqrih/validation. */
export const EMPLOYEE_COLUMNS = `id, staff_no, full_name, nationality, job_title, branch_id, department_id,
  joined_on, left_on, status, work_email, phone, version, updated_at`;

export interface EmployeeRow {
  id: string;
  staff_no: string;
  full_name: string;
  nationality: string | null;
  job_title: string | null;
  branch_id: string | null;
  department_id: string | null;
  joined_on: string | null;
  left_on: string | null;
  status: string;
  work_email: string | null;
  phone: string | null;
  version: number;
  updated_at: Date;
}

export function toEmployee(r: EmployeeRow) {
  return {
    id: r.id,
    staffNo: r.staff_no,
    fullName: r.full_name,
    nationality: r.nationality,
    jobTitle: r.job_title,
    branchId: r.branch_id,
    departmentId: r.department_id,
    joinedOn: r.joined_on,
    leftOn: r.left_on,
    status: r.status,
    workEmail: r.work_email,
    phone: r.phone,
    version: r.version,
    updatedAt: r.updated_at.toISOString(),
  };
}

/** API field name → column, for writes. Only these fields can ever be written from a request. */
export const WRITABLE: Record<string, string> = {
  staffNo: "staff_no",
  fullName: "full_name",
  nationality: "nationality",
  jobTitle: "job_title",
  branchId: "branch_id",
  departmentId: "department_id",
  joinedOn: "joined_on",
  leftOn: "left_on",
  status: "status",
  workEmail: "work_email",
  phone: "phone",
};

/** Maps Postgres constraint errors to client errors without echoing any value. */
export function mapEmployeeDbError(e: unknown): never {
  const err = e as { code?: string; constraint?: string };
  if (err.code === "23505" && err.constraint === "employee_org_staff_no") throw new ConflictException({ error: "staff_no_taken" });
  if (err.code === "23503") {
    // Composite FK (id, org_id): another org's branch/department is reported exactly like a missing one.
    const field = err.constraint?.includes("department") ? "departmentId" : "branchId";
    throw new BadRequestException({ error: "invalid_body", fields: [field] });
  }
  if (err.code === "23514") throw new BadRequestException({ error: "invalid_body", fields: ["leftOn"] });
  throw e;
}
