import { DateText, Denied, Flash, Muted, PostForm, Row } from "@/components/ui";
import { getT } from "@/i18n/server";
import { can } from "@/lib/permissions";
import { api, load, requireWorkspace } from "@/lib/server";

interface Submission {
  id: string;
  documentId: string;
  documentType: string;
  employeeId: string;
  employeeName: string;
  staffNo: string;
  currentExpiresOn: string | null;
  newExpiresOn: string;
  note: string | null;
  createdAt: string;
  file: { attachmentId: string; scanStatus: "pending" | "clean" | "infected" | "error" } | null;
}

/** HR: renewals reported by employees through self-service (M8). Accepting updates the document. */
export default async function Renewals({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const { ws, base } = await requireWorkspace();
  const { t, lang } = await getT();
  const q = await searchParams;
  const r = await load(() => api<{ items: Submission[] }>(`${base}/renewal-submissions?status=pending`));
  if (r.denied || !can(ws.role, "document.write")) return <Denied t={t} />;
  return (
    <>
      <h1>{t("renewals")}</h1>
      <Flash t={t} flash={q.flash} error={q.error} />
      <p className="help">{t("renewalsHelp")}</p>
      {r.data.items.length === 0 ? (
        <p className="help">{t("noRenewals")}</p>
      ) : (
        <ul className="spaced">
          {r.data.items.map((x) => (
            <li key={x.id}>
              <h2>
                <a href={`/employees/${x.employeeId}`}>{x.employeeName}</a> <Muted>({x.staffNo})</Muted> · {x.documentType}
              </h2>
              <p>
                {t("currentExpiry")}: <DateText iso={x.currentExpiresOn} lang={lang} /> → {t("selfNewExpiry")}: <strong><DateText iso={x.newExpiresOn} lang={lang} /></strong>
                {x.note ? <> · <Muted>“{x.note}”</Muted></> : null} · <a href={`/documents/${x.documentId}`}>{t("document")}</a>
              </p>
              <p>
                {!x.file ? (
                  <Muted>{t("noFile")}</Muted>
                ) : x.file.scanStatus === "clean" ? (
                  <a href={`/files/${x.documentId}/${x.file.attachmentId}`}>{t("viewFile")}</a>
                ) : x.file.scanStatus === "pending" ? (
                  t("fileScanning")
                ) : (
                  <strong>{t("fileBlocked")}</strong>
                )}
              </p>
              <Row>
                <PostForm action="/actions/renewals/accept" back="/renewals">
                  <input type="hidden" name="id" value={x.id} />
                  <button>{t("accept")}</button>
                </PostForm>
                <PostForm action="/actions/renewals/reject" back="/renewals">
                  <input type="hidden" name="id" value={x.id} />
                  <Row>
                    <label>
                      {t("reason")}
                      <input name="reason" required maxLength={500} />
                    </label>
                    <button className="danger">{t("reject")}</button>
                  </Row>
                </PostForm>
              </Row>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
