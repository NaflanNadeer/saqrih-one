import { EMPLOYEE_IMPORT_FIELDS } from "@saqrih/types";
import { notFound } from "next/navigation";
import { Flash, Muted, PostForm, Row, Stack } from "@/components/ui";
import { isMessageKey, type MessageKey } from "@/i18n/messages";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

type DateFormat = "DMY" | "MDY" | "YMD";
interface Batch {
  id: string;
  status: "uploaded" | "validated" | "committed" | "rolled_back";
  fileName: string | null;
  rowCount: number;
  headers: string[];
  summary: { total: number; create: number; update: number; skip: number; error: number } | null;
  suggestedColumns: Record<string, number>;
  options: { columns: Record<string, number>; dateFormat: string; onExisting: string; dateFormatChosen: boolean } | null;
  blockers: string[];
  dateFormat: { used: DateFormat | null; ambiguous: boolean } | null;
}

const FIELD_LABEL: Record<string, MessageKey> = {
  staffNo: "staffNo", fullName: "name", nationality: "nationality", jobTitle: "jobTitle", branch: "branch", department: "department",
  joinedOn: "joinedOn", leftOn: "leftOn", status: "status", workEmail: "email", phone: "phone",
};
const FORMAT_LABEL: Record<DateFormat, string> = { DMY: "DD/MM/YYYY", MDY: "MM/DD/YYYY", YMD: "YYYY-MM-DD" };

/** The import wizard: match columns → check rows → import → (undo). Nothing is written before "Import". */
export default async function ImportPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const { base } = await requireWorkspace();
  const { t, label } = await getT();
  const q = await searchParams;
  const r = await load(() => api<Batch>(`${base}/employee-imports/${id}`));
  if (r.denied) return <p>{t("denied")}</p>;
  const b = r.data;
  const back = `/imports/${id}`;
  const columns = b.options?.columns ?? b.suggestedColumns;
  const open = b.status === "uploaded" || b.status === "validated";
  // Keep an explicit date-format choice selected for the next check; "Auto" stays Auto.
  const df = b.dateFormat;
  const chosen = b.options?.dateFormatChosen && df?.used ? df.used : "";

  return (
    <Stack>
      <p>
        <a href="/imports">← {t("imports")}</a>
      </p>
      <h1>
        {b.fileName ?? t("imports")} <Muted>({b.rowCount} · {label("importStatus", b.status)})</Muted>
      </h1>
      <Flash t={t} flash={q.flash} error={q.error} />

      {open ? (
        <section aria-labelledby="step-map">
          <h2 id="step-map">1. {t("mapColumns")}</h2>
          <p className="help">{t("mapHelp")}</p>
          <PostForm action="/actions/imports/preview" back={back}>
            <input type="hidden" name="id" value={b.id} />
            <Row>
              {EMPLOYEE_IMPORT_FIELDS.map((f) => (
                <label key={f}>
                  {t(FIELD_LABEL[f] ?? "name")}
                  <select name={`col_${f}`} defaultValue={columns[f] !== undefined ? String(columns[f]) : ""}>
                    <option value="">{t("notMapped")}</option>
                    {b.headers.map((h, i) => (
                      <option key={i} value={i}>
                        {h || `#${i + 1}`}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </Row>
            <Row>
              <label>
                {t("dateFormat")}
                <select name="dateFormat" defaultValue={chosen}>
                  <option value="">Auto</option>
                  <option value="DMY">{FORMAT_LABEL.DMY}</option>
                  <option value="MDY">{FORMAT_LABEL.MDY}</option>
                  <option value="YMD">{FORMAT_LABEL.YMD}</option>
                </select>
              </label>
              <label>
                {t("onExisting")}
                <select name="onExisting" defaultValue={b.options?.onExisting ?? "skip"}>
                  <option value="skip">{t("skipExisting")}</option>
                  <option value="update">{t("updateExisting")}</option>
                </select>
              </label>
              <button>{t("preview")}</button>
            </Row>
          </PostForm>
        </section>
      ) : null}

      {b.summary ? (
        <section aria-labelledby="step-preview">
          <h2 id="step-preview">2. {t("preview")}</h2>
          {open ? <p className="help">{t("previewHelp")}</p> : null}
          <ul>
            <li>
              {b.summary.create} {t("created")}
            </li>
            <li>
              {b.summary.update} {t("updated")}
            </li>
            <li>
              {b.summary.skip} {t("skipped")}
            </li>
            <li>
              <strong>{b.summary.error}</strong> {t("withErrors")}
              {b.summary.error > 0 ? (
                <>
                  {" "}
                  · <a href={`/imports/${b.id}/errors.csv`}>{t("errorReport")}</a>
                </>
              ) : null}
            </li>
          </ul>
          {/* Say how dates were read: an expiry read as MM/DD instead of DD/MM is a compliance error. */}
          {df?.used ? (
            <p data-testid="dates-read-as">
              <strong>{t("datesReadAs", { format: FORMAT_LABEL[df.used] })}</strong> <Muted>{chosen ? t("datesChosen") : t("datesDetected")}</Muted>
            </p>
          ) : null}
          {b.blockers.length > 0 ? (
            <div role="alert">
              <p>{t("blocked")}</p>
              <ul>
                {b.blockers.map((code) => {
                  const key = `b_${code}`;
                  return <li key={code}>{isMessageKey(key) ? t(key) : code.replace(/_/g, " ")}</li>;
                })}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      {b.status === "validated" && b.summary && b.blockers.length === 0 ? (
        <section aria-labelledby="step-commit">
          <h2 id="step-commit">3. {t("commit")}</h2>
          <p className="help">{t("commitHelp")}</p>
          <PostForm action="/actions/imports/commit" back={back}>
            <input type="hidden" name="id" value={b.id} />
            <input type="hidden" name="create" value={b.summary.create} />
            <input type="hidden" name="update" value={b.summary.update} />
            <label className="check">
              <input type="checkbox" name="confirm" value="true" required /> {t("confirmCommit")}
            </label>
            {b.summary.error > 0 ? (
              <label className="check">
                <input type="checkbox" name="allowErrors" value="true" /> {t("allowErrors")}
              </label>
            ) : null}
            <p>
              <button>{t("commit")}</button>
            </p>
          </PostForm>
        </section>
      ) : null}

      {b.status === "committed" ? (
        <PostForm action="/actions/imports/rollback" back={back}>
          <input type="hidden" name="id" value={b.id} />
          <button className="danger">{t("rollback")}</button>
        </PostForm>
      ) : null}
    </Stack>
  );
}
