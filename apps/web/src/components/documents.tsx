import { DateText, ExpiryChip } from "@/components/ui";
import type { MessageKey } from "@/i18n/messages";

type T = (key: MessageKey, vars?: Record<string, string | number>) => string;

export interface DocumentItem {
  id: string;
  typeCode: string;
  employeeName: string | null;
  employeeStaffNo: string | null;
  numberMasked: string | null;
  expiresOn: string | null;
  expiry: { status: "expired" | "due" | "valid" | "none"; daysLeft: number | null };
}

/** linkBase links each row to its document page; agencies (no company document pages) pass nothing. */
export function DocumentTable({ items, t, lang, linkBase }: { items: DocumentItem[]; t: T; lang: string; linkBase?: string }) {
  return (
    <table>
      <thead>
        <tr>
          <th>{t("type")}</th>
          <th>{t("employee")}</th>
          <th>{t("number")}</th>
          <th>{t("expires")}</th>
          <th>{t("status")}</th>
        </tr>
      </thead>
      <tbody>
        {items.map((d) => (
          <tr key={d.id}>
            <td data-label={t("type")}>{linkBase ? <a href={`${linkBase}/${d.id}`}>{d.typeCode}</a> : d.typeCode}</td>
            <td data-label={t("employee")}>{d.employeeName ? `${d.employeeName} (${d.employeeStaffNo})` : "–"}</td>
            {/* Masked by the API; the full number needs its own permission and is never shown in lists. */}
            <td data-label={t("number")}>{d.numberMasked ?? "–"}</td>
            <td data-label={t("expires")}>
              <DateText iso={d.expiresOn} lang={lang} />
            </td>
            <td data-label={t("status")}>
              <ExpiryChip t={t} status={d.expiry.status} daysLeft={d.expiry.daysLeft} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

