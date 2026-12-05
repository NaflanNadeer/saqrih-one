import { getT } from "@/i18n/server";
import { type MessageKey, isMessageKey } from "@/i18n/messages";
import { WpsChecker } from "./checker";

export const metadata = { title: "WPS file checker · Saqrih One" };

const CODES = [
  "sif_header", "sif_columns", "sif_record_header", "sif_version", "sif_created", "sif_sequence", "sif_frequency", "sif_amount", "sif_extra_income", "sif_net", "sif_total", "sif_count",
  "employer_eid", "payer_eid", "payer_bank", "payer_iban", "payer_iban_bank", "month", "no_records", "too_many_records", "no_qid", "qid", "visa", "duplicate_person", "name", "name_one_word",
  "bank", "iban", "iban_bank", "account", "duplicate_account", "amount", "basic", "net", "net_zero", "days", "days_many", "days_few", "hours", "overtime_mismatch",
  "deduction_code", "deduction_note", "notes", "payment_type",
];

/** The free WPS file checker (plan section 38): checks the layout and every record of a salary file, in the browser. */
export default async function WpsCheck() {
  const { t } = await getT();
  const text: Record<string, string> = {
    pick: t("wpsPick"), unreadable: t("wpsUnreadable"), summary: t("wpsSummary"), noErrors: t("wpsNoErrors"), errors: t("wpsErrors"), warnings: t("wpsWarnings"),
    line: t("wpsLine"), notBank: t("wpsNotBank"),
  };
  for (const c of CODES) {
    const k = `w_${c}`;
    if (isMessageKey(k)) text[k] = t(k as MessageKey);
  }
  return (
    <>
      <p>
        <a href="/tools">← {t("freeTools")}</a>
      </p>
      <h1>{t("wpsChecker")}</h1>
      <p>{t("wpsIntro")}</p>
      <p className="help">{t("wpsPrivacy")}</p>
      <WpsChecker text={text} />
    </>
  );
}
