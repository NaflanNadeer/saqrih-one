/**
 * The legal texts the owner-approved rules were checked against (M7.2). See docs/sources/README.md for
 * what each file is and its known problems. Under Labour Law Art. 9 the Arabic text prevails.
 */
import type { RuleSource } from "./rules";

export const CHECKED_ON = "2026-11-29";
export const APPROVED_BY = "Owner (Saqrih One)";

const LAW_EN_URL = "https://www.mol.gov.qa/admin/LawsDocuments/Law%20No.%20%2814%29%20of%202004%20Promulgating%20the%20Labour%20Law.pdf";
const DECREE_URL = "https://almeezan.qa/legislations/decree-law/2020/18/general";

/** The English translation of Law No. 14 of 2004 (as originally issued), for the articles named. */
export const lawEn = (articles: string): RuleSource => ({
  title: `Labour Law No. 14 of 2004, ${articles} (English translation as originally issued; the Arabic text prevails, Art. 9)`,
  url: LAW_EN_URL,
  kind: "primary",
  checkedOn: CHECKED_ON,
  copy: "docs/sources/Law No (14) of the Year 2004 – Qatar Labor Law.pdf",
});

/** Decree-Law No. 18 of 2020 (Arabic), which replaced Arts. 39 and 49 among others. */
export const decree18: RuleSource = {
  title: "Decree-Law No. 18 of 2020 amending the Labour Law, amended Arts. 39 and 49 (Arabic, issued 30 August 2020)",
  url: DECREE_URL,
  kind: "primary",
  checkedOn: CHECKED_ON,
  copy: "docs/sources/decree law arabic.pdf",
};

/** The fields every owner-approved rule shares. */
export const ownerApproved = { status: "owner-approved" as const, approvedBy: APPROVED_BY, approvedOn: CHECKED_ON, openQuestions: [] as string[] };
