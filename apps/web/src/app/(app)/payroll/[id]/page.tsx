import { WPS_DEDUCTION_CODES, WPS_PAYMENT_TYPES } from "@saqrih/calculations";
import { notFound } from "next/navigation";
import { Denied, Flash, PostForm, Row, Stack } from "@/components/ui";
import { type MessageKey, isMessageKey } from "@/i18n/messages";
import { getT } from "@/i18n/server";
import { can } from "@/lib/permissions";
import { api, load, requireWorkspace } from "@/lib/server";

interface Line {
  employeeId: string; staffNo: string; fullName: string; accountMasked: string; included: boolean; days: number; basic: number; housing: number; food: number; transport: number;
  overtime: number; overtimeHours: number; otherIncome: number; deductions: number; deductionCode: string | null; paymentType: string | null; notes: string | null; net: number;
}
interface Payroll {
  id: string; month: string; approved: boolean; canApprove: boolean; downloadsEnabled: boolean; total: number; fingerprint: string;
  previous: { month: string; total: number; stopped: string[] } | null;
  lines: Line[];
  missing: { employeeId: string; staffNo: string; fullName: string }[];
  issues: { employeeId: string | null; level: "error" | "warning"; code: string }[];
  files: { id: string; fileName: string; records: number; total: number; approvedBy: string; approvedAt: string; downloadedAt: string | null; publishedAt: string | null; withdrawnAt: string | null }[];
}
const AMOUNTS = ["basic", "housing", "food", "transport", "overtime", "otherIncome", "deductions"] as const;

export default async function PayrollPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { ws, base } = await requireWorkspace();
  const { t } = await getT();
  const q = await searchParams;
  const r = await load(() => api<Payroll>(`${base}/payrolls/${id}`));
  if (r.denied) return <Denied t={t} />;
  const p = r.data;
  const back = `/payroll/${id}`;
  const write = can(ws.role, "payroll.write") && !p.approved;
  const approver = can(ws.role, "payroll.approve");
  const name = new Map(p.lines.map((l) => [l.employeeId, `${l.fullName} (${l.staffNo})`]));
  const editing = write ? p.lines.find((l) => l.employeeId === q.edit) : undefined;
  const money = (n: number) => n.toFixed(2);
  const problem = (code: string) => (isMessageKey(`w_${code}`) ? t(`w_${code}` as MessageKey) : code);
  return (
    <Stack>
      <p>
        <a href="/payroll">← {t("payroll")}</a>
      </p>
      <h1>
        {t("payroll")} {p.month} <span className="normal">({t(p.approved ? "payrollApproved" : "payrollDraft")})</span>
      </h1>
      <Flash t={t} flash={q.flash} error={q.error} />

      {!p.approved && (p.issues.length > 0 || p.missing.length > 0) ? (
        <section>
          <h2>{t("payrollProblems")}</h2>
          <ul>
            {p.issues.map((i) => (
              <li key={`${i.employeeId}${i.code}`}>
                <strong>{t(i.level === "error" ? "mustFix" : "pleaseCheck")}</strong> {i.employeeId ? <a href={`/employees/${i.employeeId}`}>{name.get(i.employeeId)}</a> : t("wpsDetails")}: {problem(i.code)}
              </li>
            ))}
            {p.missing.map((m) => (
              <li key={m.employeeId}>
                <strong>{t("pleaseCheck")}</strong>{" "}
                <a href={`/employees/${m.employeeId}`}>
                  {m.fullName} ({m.staffNo})
                </a>
                : {t("payrollMissing")}
              </li>
            ))}
          </ul>
          {write && p.missing.length > 0 ? (
            <PostForm action="/actions/payroll/create" back={back}>
              <input type="hidden" name="month" value={p.month} />
              <button className="secondary">{t("payrollAddMissing")}</button>
            </PostForm>
          ) : null}
        </section>
      ) : null}

      {editing ? (
        <section>
          <h2>
            {t("edit")}: {editing.fullName}
          </h2>
          <PostForm action="/actions/payroll/line" back={back}>
            <input type="hidden" name="id" value={p.id} />
            <input type="hidden" name="employeeId" value={editing.employeeId} />
            <Row>
              <label>
                {t("workDays")}
                <input type="number" name="days" required min={0} max={999} defaultValue={editing.days} />
              </label>
              {AMOUNTS.map((k) => (
                <label key={k}>
                  {t(`pay_${k}`)}
                  <input type="number" name={k} required min={k === "basic" ? 0.01 : 0} step="0.01" defaultValue={editing[k]} />
                </label>
              ))}
              <label>
                {t("overtimeHours")}
                <input type="number" name="overtimeHours" required min={0} max={744} step="0.01" defaultValue={editing.overtimeHours} />
              </label>
              <label>
                {t("deductionReason")}
                <select name="deductionCode" defaultValue={editing.deductionCode ?? ""}>
                  <option value="">–</option>
                  {WPS_DEDUCTION_CODES.map((c) => (
                    <option key={c} value={c}>
                      {t(`deduction_${c}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t("paymentType")}
                <select name="paymentType" defaultValue={editing.paymentType ?? ""}>
                  <option value="">–</option>
                  {WPS_PAYMENT_TYPES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label>
                {t("payNotes")}
                <input name="notes" maxLength={300} defaultValue={editing.notes ?? ""} />
              </label>
              <label>
                <input type="checkbox" name="included" value="true" defaultChecked={editing.included} /> {t("payIncluded")}
              </label>
              <button>{t("save")}</button>
              <a href={back}>{t("cancel")}</a>
            </Row>
          </PostForm>
        </section>
      ) : null}

      <section>
        <h2>{t("employees")}</h2>
        <table>
          <thead>
            <tr>
              <th>{t("employee")}</th>
              <th>{t("bankAccount")}</th>
              <th>{t("workDays")}</th>
              <th>{t("pay_basic")}</th>
              <th>{t("payExtra")}</th>
              <th>{t("pay_deductions")}</th>
              <th>{t("payNet")}</th>
              {write ? <th>{t("edit")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {p.lines.map((l) => (
              <tr key={l.employeeId}>
                <td>{name.get(l.employeeId)}</td>
                <td>{l.accountMasked}</td>
                <td>{l.days}</td>
                <td>{money(l.basic)}</td>
                <td>{money(l.housing + l.food + l.transport + l.overtime + l.otherIncome)}</td>
                <td>{money(l.deductions)}</td>
                <td>{l.included ? <strong>{money(l.net)}</strong> : t("payNotIncluded")}</td>
                {write ? (
                  <td>
                    <a href={`${back}?edit=${l.employeeId}`} aria-label={`${t("edit")}: ${l.fullName}`}>
                      {t("edit")}
                    </a>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          {t("total")}: <strong>QAR {money(p.total)}</strong>
          {p.previous ? ` (${p.previous.month}: QAR ${money(p.previous.total)})` : ""}
        </p>
        {p.previous && p.previous.stopped.length > 0 ? (
          <p>
            {t("payStopped", { month: p.previous.month })} {p.previous.stopped.join(" · ")}
          </p>
        ) : null}
      </section>

      <section>
        <h2>{t("wpsFile")}</h2>
        <p className="help">{t("payrollTestOnly")}</p>
        {approver && p.canApprove ? (
          <PostForm action="/actions/payroll/approve" back={back}>
            <input type="hidden" name="id" value={p.id} />
            <input type="hidden" name="fingerprint" value={p.fingerprint} />
            <button>{t("payrollApprove")}</button>
          </PostForm>
        ) : null}
        {!p.approved && !p.canApprove ? <p>{t("payrollNotYet")}</p> : null}
        {approver && p.approved ? (
          <Row>
            {p.downloadsEnabled ? <a href={`/files/payroll/${p.id}`}>{t("wpsDownload")}</a> : <span>{t("e_wps_export_disabled")}</span>}
            {p.files.some((f) => !f.withdrawnAt && f.publishedAt) ? (
              <span>{t("payslipsPublished")}</span>
            ) : (
              <PostForm action="/actions/payroll/publish" back={back}>
                <input type="hidden" name="id" value={p.id} />
                <button className="secondary">{t("payslipsPublish")}</button>
              </PostForm>
            )}
            <PostForm action="/actions/payroll/reopen" back={back}>
              <input type="hidden" name="id" value={p.id} />
              <button className="secondary">{t("payrollReopen")}</button>
            </PostForm>
          </Row>
        ) : null}
        {p.files.some((f) => f.downloadedAt) ? <p className="help">{t("payrollReopenHelp")}</p> : null}
        {p.files.length > 0 ? (
          <table>
            <thead>
              <tr>
                <th>{t("wpsFile")}</th>
                <th>{t("total")}</th>
                <th>{t("approvedBy")}</th>
                <th>{t("status")}</th>
              </tr>
            </thead>
            <tbody>
              {p.files.map((f) => (
                <tr key={f.id}>
                  <td>{f.fileName}</td>
                  <td>QAR {money(f.total)}</td>
                  <td>{f.approvedBy}</td>
                  <td>
                    {t(f.withdrawnAt ? "fileWithdrawn" : "payrollApproved")}
                    {f.downloadedAt ? ` · ${t("fileDownloaded")}` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>
    </Stack>
  );
}
