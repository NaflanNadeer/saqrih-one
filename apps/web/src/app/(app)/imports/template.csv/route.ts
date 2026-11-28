import { EMPLOYEE_IMPORT_FIELDS } from "@saqrih/types";

/**
 * A blank employee import template: one header row whose names the import recognises for every field,
 * so the column-matching step is pre-filled. Header only, with no sample rows that could be imported
 * by mistake. Not sensitive, so no session is needed.
 */
const HEADER: Record<(typeof EMPLOYEE_IMPORT_FIELDS)[number], string> = {
  staffNo: "Staff No",
  fullName: "Full Name",
  nationality: "Nationality",
  jobTitle: "Job Title",
  branch: "Branch",
  department: "Department",
  joinedOn: "Joined On",
  leftOn: "Left On",
  status: "Status",
  workEmail: "Work Email",
  phone: "Phone",
};

export function GET(): Response {
  // UTF-8 BOM so Excel opens Arabic names correctly when the template is filled in.
  const body = String.fromCharCode(0xfeff) + EMPLOYEE_IMPORT_FIELDS.map((f) => HEADER[f]).join(",") + "\r\n";
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="saqrih-employee-import-template.csv"',
      "Cache-Control": "no-store",
    },
  });
}
