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

const MIN_WAGE_LAW_URL = "https://www.mol.gov.qa/admin/LawsDocuments/Law%20No.%20(17)%20of%202020%20on%20the%20Determination%20of%20the%20Minimum%20Wage%20for%20Workers%20and%20Domestic%20Workers.pdf";
const MIN_WAGE_DECISION_URL = "https://www.mol.gov.qa/admin/LawsDocuments/Decision%20of%20the%20Minister%20of%20Administrative%20Development,%20Labor%20and%20Social%20Affairs%20No.%20(25)%20of%202020%20on%20Determining%20the%20Minimum%20Wage%20for%20Workers%20and%20Domestic%20Workers.pdf";

/** Law No. 17 of 2020 (unofficial English translation), checked in M7.3. */
export const minWageLaw: RuleSource = {
  title: "Law No. 17 of 2020 determining the national minimum wage for workers and domestic workers, Arts. 1–4 (unofficial English translation; issued 30 August 2020)",
  url: MIN_WAGE_LAW_URL,
  kind: "primary",
  checkedOn: CHECKED_ON,
  copy: "docs/sources/Law No. (17) of 2020.pdf",
};

/** Ministerial Decision No. 25 of 2020 (unofficial English translation), checked in M7.3. */
export const minWageDecision: RuleSource = {
  title: "Ministerial Decision No. 25 of 2020 setting the minimum wage, Arts. 1, 2, 5 (unofficial English translation)",
  url: MIN_WAGE_DECISION_URL,
  kind: "primary",
  checkedOn: CHECKED_ON,
  copy: "docs/sources/Ministerial Decision No. 25 of 2020.pdf",
};
