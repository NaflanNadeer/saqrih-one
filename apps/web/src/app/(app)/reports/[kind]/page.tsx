import { notFound } from "next/navigation";
import { DateText, Denied, Empty, ExpiryChip, Row } from "@/components/ui";
import { getT } from "@/i18n/server";
import { api, load, requireWorkspace } from "@/lib/server";

const KINDS = ["overdue", "expiring", "missing"] as const;
type Kind = (typeof KINDS)[number];

interface Report {
  count: number;
  items: { typeName: string; staffNo: string | null; employeeName: string | null; expiresOn: string | null; daysLeft: number | null; subject: string }[];
}

export default async function ReportPage({ params }: { params: Promise<{ kind: string }> }) {
  const { kind } = await params;
  if (!KINDS.includes(kind as Kind)) notFound();
  const { base } = await requireWorkspace();
  const { t, lang } = await getT();
  const r = await load(() => api<Report>(`${base}/reports/${kind}`));
  const statusOf = (d: number | null) => (d === null ? "none" : d < 0 ? "expired" : d <= 30 ? "due" : "valid");
  return (
    <>
      <h1>{t("reports")}</h1>
      <Row>
        {KINDS.map((k) => (
          <a key={k} className={`button ${k === kind ? "" : "secondary"}`} aria-current={k === kind ? "page" : undefined} href={`/reports/${k}`}>
            {t(k === "expiring" ? "expiring" : k)}
          </a>
        ))}
        {/* Downloaded through the web server, which adds the session token; the browser never holds it. */}
        <a className="button secondary" href={`/reports/${kind}/csv`} download>
          {t("downloadCsv")}
        </a>
      </Row>
      <p />
      {r.denied ? (
        <Denied t={t} />
      ) : r.data.items.length === 0 ? (
        <Empty t={t} />
      ) : (
        <table>
          <thead>
            <tr>
              <th>{t("type")}</th>
              <th>{t("staffNo")}</th>
              <th>{t("employee")}</th>
              <th>{t("expires")}</th>
              <th>{t("status")}</th>
            </tr>
          </thead>
          <tbody>
            {r.data.items.map((i, n) => (
              <tr key={n}>
                <td data-label={t("type")}>{i.typeName}</td>
                <td data-label={t("staffNo")}>{i.staffNo ?? "–"}</td>
                <td data-label={t("employee")}>{i.employeeName ?? (i.subject === "organisation" ? "—" : "–")}</td>
                <td data-label={t("expires")}>
                  <DateText iso={i.expiresOn} lang={lang} />
                </td>
                <td data-label={t("status")}>
                  {kind === "missing" ? <strong>{t("missing")}</strong> : <ExpiryChip t={t} status={statusOf(i.daysLeft)} daysLeft={i.daysLeft} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
