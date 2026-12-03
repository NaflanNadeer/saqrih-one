import { DateText, Denied, ExpiryChip, Flash, Muted, Row } from "@/components/ui";
import { getT } from "@/i18n/server";
import { ApiError, api, requireWorkspace } from "@/lib/server";

interface SelfView {
  employee: { id: string; staffNo: string; fullName: string; jobTitle: string | null; status: string };
  documents: {
    id: string;
    typeCode: string;
    typeName: string;
    expiresOn: string | null;
    expiry: { status: "expired" | "due" | "valid" | "none"; daysLeft: number | null };
    pendingSubmission: { id: string; newExpiresOn: string; createdAt: string } | null;
  }[];
  submissions: {
    id: string;
    documentId: string;
    documentType: string;
    newExpiresOn: string;
    status: string;
    reason: string | null;
    createdAt: string;
    file: { attachmentId: string; scanStatus: "pending" | "clean" | "infected" | "error" } | null;
  }[];
}

type T = Awaited<ReturnType<typeof getT>>["t"];

/** A report waiting for HR: its file's state, and a way to add the file if there is none yet. */
function PendingReport({ t, id, date, file }: { t: T; id: string; date: string; file: SelfView["submissions"][number]["file"] }) {
  return (
    <div role="status">
      <p>{t("waitingForHr", { date })}</p>
      {file ? (
        <p>{file.scanStatus === "pending" ? t("fileScanning") : file.scanStatus === "clean" ? t("fileReady") : t("fileBlocked")}</p>
      ) : (
        <form method="post" action="/actions/self/attach" encType="multipart/form-data">
          <input type="hidden" name="back" value="/my" />
          <input type="hidden" name="id" value={id} />
          <Row>
            <label>
              {t("addFile")}
              <input type="file" name="file" required accept="image/jpeg,image/png,application/pdf" />
            </label>
            <button className="secondary">{t("addFile")}</button>
          </Row>
        </form>
      )}
    </div>
  );
}

/**
 * A worker's own page (M8 self-service): their record and documents with expiry, and a form to report a
 * renewal for HR to check. The API and the database both limit this member to their own record.
 */
export default async function MyDocuments({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { base } = await requireWorkspace();
  const { t, lang, label } = await getT();
  const q = await searchParams;
  let v: SelfView;
  try {
    v = await api<SelfView>(`${base}/self`);
  } catch (e) {
    if (e instanceof ApiError && e.status === 403) return <Denied t={t} />;
    if (e instanceof ApiError && e.status === 404) return <Flash t={t} error="not_linked" />;
    throw e;
  }
  const today = new Date(Date.now() + 3 * 3_600_000).toISOString().slice(0, 10);
  return (
    <>
      <h1>{t("myDocuments")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <p className="help">{t("selfHelp")}</p>
      <p>
        <strong>{v.employee.fullName}</strong> <Muted>({v.employee.staffNo})</Muted>
        {v.employee.jobTitle ? <> · {v.employee.jobTitle}</> : null} · {label("employeeStatus", v.employee.status)}
      </p>
      {v.documents.length === 0 ? (
        <p className="help">{t("noItems")}</p>
      ) : (
        <ul className="spaced" aria-label={t("documents")}>
          {v.documents.map((d) => (
            <li key={d.id}>
              <h2>{d.typeName}</h2>
              <p>
                <ExpiryChip t={t} status={d.expiry.status} daysLeft={d.expiry.daysLeft} /> <DateText iso={d.expiresOn} lang={lang} />
              </p>
              {d.pendingSubmission ? (
                <PendingReport t={t} id={d.pendingSubmission.id} date={d.pendingSubmission.newExpiresOn} file={v.submissions.find((x) => x.id === d.pendingSubmission!.id)?.file ?? null} />
              ) : (
                <details>
                  <summary>{t("reportRenewal")}</summary>
                  <form method="post" action="/actions/self/renew" encType="multipart/form-data">
                    <input type="hidden" name="back" value="/my" />
                    <input type="hidden" name="documentId" value={d.id} />
                    <Row>
                      <label>
                        {t("selfNewExpiry")}
                        <input type="date" name="newExpiresOn" required min={d.expiresOn && d.expiresOn > today ? d.expiresOn : today} />
                      </label>
                      <label>
                        {t("noteOptional")}
                        <input name="note" maxLength={500} />
                      </label>
                      <label>
                        {t("attachPhoto")}
                        <input type="file" name="file" accept="image/jpeg,image/png,application/pdf" aria-describedby={`help-${d.id}`} />
                      </label>
                    </Row>
                    <p id={`help-${d.id}`} className="help">
                      {t("attachHelp")}
                    </p>
                    <p>
                      <button>{t("reportRenewal")}</button>
                    </p>
                  </form>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
      {v.submissions.length ? (
        <>
          <h2>{t("mySubmissions")}</h2>
          <table>
            <thead>
              <tr>
                <th>{t("document")}</th>
                <th>{t("selfNewExpiry")}</th>
                <th>{t("status")}</th>
              </tr>
            </thead>
            <tbody>
              {v.submissions.map((x) => (
                <tr key={x.id}>
                  <td data-label={t("document")}>{x.documentType}</td>
                  <td data-label={t("selfNewExpiry")}>
                    <DateText iso={x.newExpiresOn} lang={lang} />
                  </td>
                  <td data-label={t("status")}>
                    {label("renewalStatus", x.status)}
                    {x.reason ? <Muted> · {x.reason}</Muted> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </>
  );
}
