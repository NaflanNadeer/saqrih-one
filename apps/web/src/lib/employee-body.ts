// Server-side: turns the employee form into an API request body.
/** Reads the employee form into an API body. Empty optional fields become null (cleared). */
export function employeeBody(form: FormData, forCreate: boolean): Record<string, unknown> {
  const v = (k: string) => {
    const x = form.get(k);
    return typeof x === "string" ? x.trim() : "";
  };
  const optional = (k: string) => (v(k) === "" ? (forCreate ? undefined : null) : v(k));
  const body: Record<string, unknown> = {
    staffNo: v("staffNo"),
    fullName: v("fullName"),
    nationality: optional("nationality"),
    jobTitle: optional("jobTitle"),
    branchId: optional("branchId"),
    departmentId: optional("departmentId"),
    joinedOn: optional("joinedOn"),
    leftOn: optional("leftOn"),
    status: v("status") || "active",
    workEmail: optional("workEmail"),
    phone: optional("phone"),
  };
  for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
  return body;
}
