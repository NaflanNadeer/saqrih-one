import { EMPLOYEE_STATUSES } from "@saqrih/types";
import type { Labeller } from "@/i18n/labels";
import type { MessageKey } from "@/i18n/messages";
import { Row } from "./ui";

type T = (key: MessageKey, vars?: Record<string, string | number>) => string;

export interface EmployeeValues {
  staffNo?: string;
  fullName?: string;
  nationality?: string | null;
  jobTitle?: string | null;
  branchId?: string | null;
  departmentId?: string | null;
  joinedOn?: string | null;
  leftOn?: string | null;
  status?: string;
  workEmail?: string | null;
  phone?: string | null;
}

/** Labelled inputs for an employee record. Validation is the API's; the browser only gets hints. */
export function EmployeeFields({ t, label, v = {}, branches, departments }: { t: T; label: Labeller; v?: EmployeeValues; branches: { id: string; name: string }[]; departments: { id: string; name: string }[] }) {
  return (
    <>
      <Row>
        <label>
          {t("staffNo")}
          <input name="staffNo" required maxLength={40} defaultValue={v.staffNo ?? ""} />
        </label>
        <label>
          {t("name")}
          <input name="fullName" required maxLength={200} size={32} defaultValue={v.fullName ?? ""} />
        </label>
        <label>
          {t("nationality")}
          <input name="nationality" maxLength={2} size={4} pattern="[A-Za-z]{2}" defaultValue={v.nationality ?? ""} />
        </label>
        <label>
          {t("jobTitle")}
          <input name="jobTitle" maxLength={120} defaultValue={v.jobTitle ?? ""} />
        </label>
      </Row>
      <Row>
        <label>
          {t("branch")}
          <select name="branchId" defaultValue={v.branchId ?? ""}>
            <option value="">{t("none")}</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("department")}
          <select name="departmentId" defaultValue={v.departmentId ?? ""}>
            <option value="">{t("none")}</option>
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("joinedOn")}
          <input type="date" name="joinedOn" defaultValue={v.joinedOn ?? ""} />
        </label>
        <label>
          {t("leftOn")}
          <input type="date" name="leftOn" defaultValue={v.leftOn ?? ""} />
        </label>
        <label>
          {t("status")}
          <select name="status" defaultValue={v.status ?? "active"}>
            {EMPLOYEE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {label("employeeStatus", s)}
              </option>
            ))}
          </select>
        </label>
      </Row>
      <Row>
        <label>
          {t("email")}
          <input type="email" name="workEmail" maxLength={254} defaultValue={v.workEmail ?? ""} />
        </label>
        <label>
          {t("phone")}
          <input type="tel" name="phone" maxLength={24} defaultValue={v.phone ?? ""} />
        </label>
      </Row>
    </>
  );
}
